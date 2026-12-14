use std::net::{Ipv4Addr, Ipv6Addr};

use chrono::DateTime;
use serde_json::Value;
use uuid::Uuid;

const MAX_SCHEMA_DEPTH: usize = 64;

/// Validates `input` against a JSON Schema subset (`type`, `required`, `properties`,
/// `additionalProperties`, `enum`, `const`, `minimum`, `maximum`, `exclusiveMinimum`,
/// `exclusiveMaximum`, `minLength`, `maxLength`, `items`, `minItems`, `maxItems`,
/// `oneOf`, `anyOf`, `allOf`, and `format` for `uuid`, `date-time`, `ipv4`, `ipv6`).
pub fn validate_json_schema(schema: &Value, input: &Value) -> Result<(), String> {
    validate_at_path(schema, input, "$", 0)
}

fn validate_at_path(schema: &Value, input: &Value, path: &str, depth: usize) -> Result<(), String> {
    if depth > MAX_SCHEMA_DEPTH {
        return Err(format!(
            "{path}: schema validation exceeded max depth ({MAX_SCHEMA_DEPTH})"
        ));
    }

    match schema {
        Value::Bool(true) => return Ok(()),
        Value::Bool(false) => {
            return Err(format!("{path}: schema rejects all values"));
        }
        Value::Object(_) => {}
        _ => {
            return Err(format!("{path}: invalid schema definition"));
        }
    }

    let Some(obj) = schema.as_object() else {
        return Ok(());
    };

    if let Some(const_val) = obj.get("const")
        && input != const_val
    {
        return Err(format!(
            "{path}: expected constant value {const_val}, got {input}"
        ));
    }

    if let Some(enum_arr) = obj.get("enum").and_then(Value::as_array)
        && !enum_arr.iter().any(|v| v == input)
    {
        return Err(format!(
            "{path}: value {input} is not one of allowed enum values"
        ));
    }

    if let Some(type_val) = obj.get("type") {
        check_type(type_val, input, path)?;
    }

    match input {
        Value::String(s) => check_string_constraints(obj, s, path)?,
        Value::Number(n) => check_number_constraints(obj, n, path)?,
        Value::Array(arr) => check_array_constraints(obj, arr, path, depth)?,
        Value::Object(map) => check_object_constraints(obj, map, path, depth)?,
        Value::Bool(_) | Value::Null => {}
    }

    if let Some(all_of) = obj.get("allOf").and_then(Value::as_array) {
        for (idx, sub) in all_of.iter().enumerate() {
            validate_at_path(sub, input, path, depth + 1)
                .map_err(|e| format!("{path} (allOf[{idx}]): {e}"))?;
        }
    }

    if let Some(any_of) = obj.get("anyOf").and_then(Value::as_array)
        && !any_of.is_empty()
    {
        let mut errs = Vec::with_capacity(any_of.len());
        let mut matched = false;
        for sub in any_of {
            match validate_at_path(sub, input, path, depth + 1) {
                Ok(()) => {
                    matched = true;
                    break;
                }
                Err(e) => errs.push(e),
            }
        }
        if !matched {
            return Err(format!(
                "{path}: input did not satisfy anyOf schemas ({})",
                errs.join("; ")
            ));
        }
    }

    if let Some(one_of) = obj.get("oneOf").and_then(Value::as_array)
        && !one_of.is_empty()
    {
        let mut matches = 0usize;
        let mut errs = Vec::new();
        for sub in one_of {
            match validate_at_path(sub, input, path, depth + 1) {
                Ok(()) => matches += 1,
                Err(e) => errs.push(e),
            }
        }
        if matches != 1 {
            return Err(format!(
                "{path}: expected exactly 1 matching oneOf schema, matched {matches} ({})",
                errs.join("; ")
            ));
        }
    }

    Ok(())
}

fn check_type(type_val: &Value, input: &Value, path: &str) -> Result<(), String> {
    match type_val {
        Value::String(expected) => {
            if matches_json_type(expected, input) {
                Ok(())
            } else {
                Err(format!(
                    "{path}: expected type '{expected}', got {}",
                    json_type_name(input)
                ))
            }
        }
        Value::Array(allowed) => {
            let ok = allowed
                .iter()
                .filter_map(Value::as_str)
                .any(|t| matches_json_type(t, input));
            if ok {
                Ok(())
            } else {
                let expected: Vec<&str> = allowed.iter().filter_map(Value::as_str).collect();
                Err(format!(
                    "{path}: expected one of types [{}], got {}",
                    expected.join(", "),
                    json_type_name(input)
                ))
            }
        }
        _ => Err(format!("{path}: invalid 'type' schema constraint")),
    }
}

fn matches_json_type(expected: &str, input: &Value) -> bool {
    match expected {
        "object" => input.is_object(),
        "array" => input.is_array(),
        "string" => input.is_string(),
        "boolean" => input.is_boolean(),
        "null" => input.is_null(),
        "number" => input.as_f64().is_some_and(f64::is_finite),
        "integer" => {
            input.is_i64()
                || input.is_u64()
                || input
                    .as_f64()
                    .is_some_and(|f| f.is_finite() && f.fract() == 0.0)
        }
        _ => true,
    }
}

fn json_type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                "integer"
            } else {
                "number"
            }
        }
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn check_string_constraints(
    obj: &serde_json::Map<String, Value>,
    s: &str,
    path: &str,
) -> Result<(), String> {
    let len = s.chars().count();
    if let Some(min_len) = obj.get("minLength").and_then(Value::as_u64)
        && (len as u64) < min_len
    {
        return Err(format!(
            "{path}: string length {len} is less than minLength {min_len}"
        ));
    }
    if let Some(max_len) = obj.get("maxLength").and_then(Value::as_u64)
        && (len as u64) > max_len
    {
        return Err(format!(
            "{path}: string length {len} exceeds maxLength {max_len}"
        ));
    }
    if let Some(fmt) = obj.get("format").and_then(Value::as_str) {
        match fmt {
            "uuid" => {
                if Uuid::parse_str(s).is_err() {
                    return Err(format!("{path}: '{s}' is not a valid uuid"));
                }
            }
            "date-time" => {
                if DateTime::parse_from_rfc3339(s).is_err() {
                    return Err(format!("{path}: '{s}' is not a valid RFC3339 date-time"));
                }
            }
            "ipv4" => {
                if s.parse::<Ipv4Addr>().is_err() {
                    return Err(format!("{path}: '{s}' is not a valid ipv4 address"));
                }
            }
            "ipv6" if s.parse::<Ipv6Addr>().is_err() => {
                return Err(format!("{path}: '{s}' is not a valid ipv6 address"));
            }
            _ => {}
        }
    }
    Ok(())
}

fn check_number_constraints(
    obj: &serde_json::Map<String, Value>,
    n: &serde_json::Number,
    path: &str,
) -> Result<(), String> {
    let Some(val) = n.as_f64() else {
        return Err(format!("{path}: number is not representable as finite f64"));
    };
    if !val.is_finite() {
        return Err(format!("{path}: number must be finite"));
    }

    let excl_min_bool = obj
        .get("exclusiveMinimum")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if let Some(min) = obj.get("minimum").and_then(Value::as_f64) {
        if excl_min_bool {
            if val <= min {
                return Err(format!("{path}: {val} must be strictly greater than {min}"));
            }
        } else if val < min {
            return Err(format!("{path}: {val} is less than minimum {min}"));
        }
    }
    if let Some(excl_min) = obj.get("exclusiveMinimum").and_then(Value::as_f64)
        && val <= excl_min
    {
        return Err(format!(
            "{path}: {val} must be strictly greater than exclusiveMinimum {excl_min}"
        ));
    }

    let excl_max_bool = obj
        .get("exclusiveMaximum")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if let Some(max) = obj.get("maximum").and_then(Value::as_f64) {
        if excl_max_bool {
            if val >= max {
                return Err(format!("{path}: {val} must be strictly less than {max}"));
            }
        } else if val > max {
            return Err(format!("{path}: {val} exceeds maximum {max}"));
        }
    }
    if let Some(excl_max) = obj.get("exclusiveMaximum").and_then(Value::as_f64)
        && val >= excl_max
    {
        return Err(format!(
            "{path}: {val} must be strictly less than exclusiveMaximum {excl_max}"
        ));
    }

    Ok(())
}

fn check_array_constraints(
    obj: &serde_json::Map<String, Value>,
    arr: &[Value],
    path: &str,
    depth: usize,
) -> Result<(), String> {
    if let Some(min_items) = obj.get("minItems").and_then(Value::as_u64)
        && (arr.len() as u64) < min_items
    {
        return Err(format!(
            "{path}: array length {} is less than minItems {min_items}",
            arr.len()
        ));
    }
    if let Some(max_items) = obj.get("maxItems").and_then(Value::as_u64)
        && (arr.len() as u64) > max_items
    {
        return Err(format!(
            "{path}: array length {} exceeds maxItems {max_items}",
            arr.len()
        ));
    }
    if let Some(items) = obj.get("items") {
        match items {
            Value::Object(_) | Value::Bool(_) => {
                for (idx, elem) in arr.iter().enumerate() {
                    let elem_path = format!("{path}[{idx}]");
                    validate_at_path(items, elem, &elem_path, depth + 1)?;
                }
            }
            Value::Array(tuple_schemas) => {
                for (idx, sub) in tuple_schemas.iter().enumerate() {
                    if let Some(elem) = arr.get(idx) {
                        let elem_path = format!("{path}[{idx}]");
                        validate_at_path(sub, elem, &elem_path, depth + 1)?;
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn check_object_constraints(
    obj: &serde_json::Map<String, Value>,
    map: &serde_json::Map<String, Value>,
    path: &str,
    depth: usize,
) -> Result<(), String> {
    if let Some(required) = obj.get("required").and_then(Value::as_array) {
        for req in required {
            if let Some(req_key) = req.as_str()
                && !map.contains_key(req_key)
            {
                return Err(format!("{path}: missing required property '{req_key}'"));
            }
        }
    }

    let props = obj.get("properties").and_then(Value::as_object);
    if let Some(props_map) = props {
        for (prop_name, prop_schema) in props_map {
            if let Some(val) = map.get(prop_name) {
                let prop_path = format!("{path}.{prop_name}");
                validate_at_path(prop_schema, val, &prop_path, depth + 1)?;
            }
        }
    }

    if let Some(addl) = obj.get("additionalProperties") {
        for (key, val) in map {
            let declared = props.is_some_and(|p| p.contains_key(key));
            if declared {
                continue;
            }
            match addl {
                Value::Bool(false) => {
                    return Err(format!("{path}: unexpected additional property '{key}'"));
                }
                Value::Bool(true) => {}
                Value::Object(_) => {
                    let prop_path = format!("{path}.{key}");
                    validate_at_path(addl, val, &prop_path, depth + 1)?;
                }
                _ => {}
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_json_schema;
    use serde_json::json;

    #[test]
    fn validates_types_required_bounds_and_additional_properties() {
        let schema = json!({
            "type": "object",
            "required": ["brightness"],
            "properties": {
                "brightness": { "type": "integer", "minimum": 0, "maximum": 100 },
                "label": { "type": "string", "minLength": 1, "maxLength": 16 }
            },
            "additionalProperties": false
        });

        assert!(validate_json_schema(&schema, &json!({ "brightness": 50 })).is_ok());
        assert!(validate_json_schema(&schema, &json!({ "brightness": 50.0 })).is_ok());
        assert!(
            validate_json_schema(&schema, &json!({ "brightness": 50, "label": "Lamp" })).is_ok()
        );

        assert!(validate_json_schema(&schema, &json!({})).is_err());
        assert!(validate_json_schema(&schema, &json!({ "brightness": 101 })).is_err());
        assert!(validate_json_schema(&schema, &json!({ "brightness": 50.5 })).is_err());
        assert!(validate_json_schema(&schema, &json!({ "brightness": "50" })).is_err());
        assert!(
            validate_json_schema(&schema, &json!({ "brightness": 50, "extra": true })).is_err()
        );
        assert!(validate_json_schema(&schema, &json!({ "brightness": 50, "label": "" })).is_err());
    }

    #[test]
    fn validates_union_types_enum_const_and_formats() {
        let schema = json!({
            "type": "object",
            "required": ["id", "ts", "ip", "mode", "version"],
            "properties": {
                "id": { "type": "string", "format": "uuid" },
                "ts": { "type": "string", "format": "date-time" },
                "ip": { "type": ["string", "null"], "format": "ipv4" },
                "ip6": { "type": "string", "format": "ipv6" },
                "mode": { "type": "string", "enum": ["heat", "cool", "auto"] },
                "version": { "const": 1 }
            }
        });

        assert!(
            validate_json_schema(
                &schema,
                &json!({
                    "id": "550e8400-e29b-41d4-a716-446655440000",
                    "ts": "2026-12-14T01:00:00Z",
                    "ip": "192.168.1.42",
                    "ip6": "fe80::1",
                    "mode": "auto",
                    "version": 1
                })
            )
            .is_ok()
        );
        assert!(
            validate_json_schema(
                &schema,
                &json!({
                    "id": "not-a-uuid",
                    "ts": "2026-12-14T01:00:00Z",
                    "ip": null,
                    "mode": "auto",
                    "version": 1
                })
            )
            .is_err()
        );
        assert!(
            validate_json_schema(
                &schema,
                &json!({
                    "id": "550e8400-e29b-41d4-a716-446655440000",
                    "ts": "2026-12-14T01:00:00Z",
                    "ip": "999.1.1.1",
                    "mode": "auto",
                    "version": 1
                })
            )
            .is_err()
        );
    }

    #[test]
    fn validates_combinators_exclusive_bounds_and_arrays() {
        let schema = json!({
            "type": "object",
            "properties": {
                "tags": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 3,
                    "items": { "type": "string", "minLength": 1 }
                },
                "delta": {
                    "type": "number",
                    "exclusiveMinimum": 0,
                    "exclusiveMaximum": 10
                }
            },
            "oneOf": [
                { "required": ["a"] },
                { "required": ["b"] }
            ],
            "anyOf": [
                { "required": ["tags"] },
                { "required": ["delta"] }
            ],
            "allOf": [
                { "type": "object" }
            ]
        });

        assert!(
            validate_json_schema(&schema, &json!({ "a": 1, "tags": ["ok"], "delta": 5.5 })).is_ok()
        );
        assert!(validate_json_schema(&schema, &json!({ "a": 1, "b": 2, "tags": ["ok"] })).is_err());
        assert!(validate_json_schema(&schema, &json!({ "a": 1, "delta": 0 })).is_err());
        assert!(validate_json_schema(&schema, &json!({ "a": 1, "delta": 10 })).is_err());
        assert!(validate_json_schema(&schema, &json!({ "a": 1, "tags": [] })).is_err());
    }
}
