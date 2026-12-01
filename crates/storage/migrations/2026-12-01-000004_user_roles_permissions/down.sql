ALTER TABLE sessions DROP COLUMN impersonating_role_id;
ALTER TABLE admin_users DROP COLUMN avatar_data_url;
ALTER TABLE admin_users DROP COLUMN display_name;
ALTER TABLE admin_users DROP COLUMN role_id;
DROP TABLE IF EXISTS roles;
