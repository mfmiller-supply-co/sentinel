import * as THREE from "three";
import type { TwinDetectionKind } from "./twinCameraPresence";

/**
 * Optional normalized 2D/3D COCO-17 pose keypoints (`[x, y, confidence]` or `[x, y, z, confidence]`)
 * ready to drive the wireframe humanoid directly from snapshot/RTSP pose inference (MoveNet / YOLOv8-pose).
 */
export interface GhostPoseKeypoint {
    /** Normalized horizontal offset (-0.5..+0.5) or local meters */
    x: number;
    /** Height from ground in meters (0 = ankles, ~1.65 = head) */
    y: number;
    /** Optional depth offset in meters (forward/back) */
    z?: number;
    confidence: number;
}

export interface GhostHologramHandle {
    group: THREE.Group;
    scanlineUniforms: Array<{ uTime: { value: number } }>;
}

function createHologramShellMaterial(
    accentHex: string,
    opacity: number,
    scanlineUniforms: Array<{ uTime: { value: number } }>,
): THREE.ShaderMaterial {
    const uTime = { value: 0 };
    scanlineUniforms.push({ uTime });
    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
            uColor: { value: new THREE.Color(accentHex) },
            uOpacity: { value: opacity },
            uTime,
        },
        vertexShader: /* glsl */ `
            varying vec3 vNormalW;
            varying vec3 vViewDir;
            varying float vLocalY;
            void main() {
                vLocalY = position.y;
                vec4 worldPos = modelMatrix * vec4(position, 1.0);
                vNormalW = normalize(mat3(modelMatrix) * normal);
                vViewDir = normalize(cameraPosition - worldPos.xyz);
                gl_Position = projectionMatrix * viewMatrix * worldPos;
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform float uOpacity;
            uniform float uTime;
            varying vec3 vNormalW;
            varying vec3 vViewDir;
            varying float vLocalY;
            void main() {
                float fresnel = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vViewDir))), 2.1);
                float scan = 0.5 + 0.5 * sin(vLocalY * 34.0 - uTime * 5.2);
                float sweep = smoothstep(0.82, 1.0, 0.5 + 0.5 * sin(vLocalY * 2.4 - uTime * 2.1));
                float alpha = (0.14 + fresnel * 0.42 + scan * 0.1 + sweep * 0.24) * uOpacity;
                if (alpha < 0.01) discard;
                gl_FragColor = vec4(uColor * (1.0 + sweep * 0.55), alpha);
            }
        `,
    });
}

function addWirePart(
    parent: THREE.Group,
    geom: THREE.BufferGeometry,
    shellMat: THREE.Material,
    wireMat: THREE.LineBasicMaterial,
    pos: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    resourceId?: string,
    edgeThreshold = 18,
): void {
    const part = new THREE.Group();
    part.position.set(pos[0], pos[1], pos[2]);
    part.rotation.set(rot[0], rot[1], rot[2]);

    const mesh = new THREE.Mesh(geom, shellMat);
    mesh.renderOrder = 5;
    if (resourceId) mesh.userData.twinPinResourceId = resourceId;
    part.add(mesh);

    const edges = new THREE.EdgesGeometry(geom, edgeThreshold);
    const wire = new THREE.LineSegments(edges, wireMat);
    wire.renderOrder = 6;
    if (resourceId) wire.userData.twinPinResourceId = resourceId;
    part.add(wire);

    parent.add(part);
}

function addBoneLink(
    parent: THREE.Group,
    a: [number, number, number],
    b: [number, number, number],
    wireMat: THREE.LineBasicMaterial,
    jointMat: THREE.MeshBasicMaterial,
    resourceId?: string,
): void {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const lineGeom = new THREE.BufferGeometry().setFromPoints([va, vb]);
    const line = new THREE.Line(lineGeom, wireMat);
    line.renderOrder = 7;
    if (resourceId) line.userData.twinPinResourceId = resourceId;
    parent.add(line);

    for (const pt of [va, vb]) {
        const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.028, 0), jointMat);
        node.position.copy(pt);
        node.renderOrder = 7;
        if (resourceId) node.userData.twinPinResourceId = resourceId;
        parent.add(node);
    }
}

/**
 * Builds an Assassin's Creed–style holographic wireframe silhouette ghost for a detected object:
 * - `person` / `doorbell`: sculpted low-poly mid-stride humanoid + inner skeletal joint wireframe (or real COCO-17 pose!)
 * - `vehicle`: low-poly wireframe sedan/SUV silhouette
 * - `animal`: compact low-poly wireframe quadruped
 * - `package`: wireframe parcel box with glowing seams
 * - `motion`: hovering holographic radar prism
 */
export function buildGhostSilhouette(opts: {
    kind: TwinDetectionKind;
    accentHex: string;
    opacity?: number;
    resourceId?: string;
    isEcho?: boolean;
    poseKeypoints?: ReadonlyArray<GhostPoseKeypoint>;
}): GhostHologramHandle {
    const { kind, accentHex, opacity = 1.0, resourceId, isEcho = false, poseKeypoints } = opts;
    const group = new THREE.Group();
    const scanlineUniforms: Array<{ uTime: { value: number } }> = [];

    const shellOpacity = isEcho ? opacity * 0.42 : opacity * 0.85;
    const wireOpacity = isEcho ? opacity * 0.48 : Math.min(1, opacity * 0.92);

    const shellMat = createHologramShellMaterial(accentHex, shellOpacity, scanlineUniforms);
    const wireMat = new THREE.LineBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: wireOpacity,
        depthWrite: false,
        toneMapped: false,
    });
    const jointMat = new THREE.MeshBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: wireOpacity,
        depthWrite: false,
        toneMapped: false,
    });

    if (kind === "person" || kind === "doorbell") {
        // If real 17-keypoint skeletal data is provided (COCO order), render the exact live pose!
        if (poseKeypoints && poseKeypoints.length >= 17) {
            const pairs: ReadonlyArray<[number, number]> = [
                [0, 5],
                [0, 6],
                [5, 6],
                [5, 7],
                [7, 9],
                [6, 8],
                [8, 10],
                [5, 11],
                [6, 12],
                [11, 12],
                [11, 13],
                [13, 15],
                [12, 14],
                [14, 16],
            ];
            for (const [i, j] of pairs) {
                const kpA = poseKeypoints[i];
                const kpB = poseKeypoints[j];
                if (!kpA || !kpB || kpA.confidence < 0.25 || kpB.confidence < 0.25) continue;
                addBoneLink(
                    group,
                    [kpA.x, kpA.y, kpA.z ?? 0],
                    [kpB.x, kpB.y, kpB.z ?? 0],
                    wireMat,
                    jointMat,
                    resourceId,
                );
            }
            const head = poseKeypoints[0];
            if (head && head.confidence >= 0.25) {
                addWirePart(
                    group,
                    new THREE.IcosahedronGeometry(0.105, 1),
                    shellMat,
                    wireMat,
                    [head.x, head.y, head.z ?? 0],
                    [0, 0, 0],
                    resourceId,
                    12,
                );
            }
            return { group, scanlineUniforms };
        }

        // Sculpted Assassin's Creed Animus mid-stride humanoid wireframe + inner skeleton
        // Head (faceted icosahedron)
        addWirePart(
            group,
            new THREE.IcosahedronGeometry(0.11, 1),
            shellMat,
            wireMat,
            [0, 1.62, 0.02],
            [0, 0, 0],
            resourceId,
            10,
        );
        // Sculpted upper torso (tapered athletic chest)
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.175, 0.135, 0.46, 6),
            shellMat,
            wireMat,
            [0, 1.24, 0],
            [0.05, Math.PI / 6, 0],
            resourceId,
            15,
        );
        // Pelvis / hips
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.14, 0.125, 0.18, 6),
            shellMat,
            wireMat,
            [0, 0.92, 0],
            [0, Math.PI / 6, 0],
            resourceId,
            15,
        );

        // Articulated skeletal arms (natural walking swing)
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.042, 0.036, 0.3, 5),
            shellMat,
            wireMat,
            [-0.21, 1.27, 0.05],
            [-0.28, 0, 0.1],
            resourceId,
        );
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.035, 0.028, 0.28, 5),
            shellMat,
            wireMat,
            [-0.23, 1.03, 0.15],
            [-0.62, 0, 0.06],
            resourceId,
        );
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.042, 0.036, 0.3, 5),
            shellMat,
            wireMat,
            [0.21, 1.27, -0.05],
            [0.32, 0, -0.1],
            resourceId,
        );
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.035, 0.028, 0.28, 5),
            shellMat,
            wireMat,
            [0.22, 1.01, -0.14],
            [0.12, 0, -0.06],
            resourceId,
        );

        // Articulated mid-stride legs (front left stride, trailing right stride)
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.064, 0.05, 0.43, 5),
            shellMat,
            wireMat,
            [-0.095, 0.67, 0.09],
            [-0.28, 0, 0],
            resourceId,
        );
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.048, 0.036, 0.44, 5),
            shellMat,
            wireMat,
            [-0.095, 0.25, 0.16],
            [0.06, 0, 0],
            resourceId,
        );
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.064, 0.05, 0.43, 5),
            shellMat,
            wireMat,
            [0.095, 0.67, -0.08],
            [0.3, 0, 0],
            resourceId,
        );
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.048, 0.036, 0.44, 5),
            shellMat,
            wireMat,
            [0.095, 0.25, -0.2],
            [0.22, 0, 0],
            resourceId,
        );

        // Crisp glowing skeletal spine & shoulder joint nodes inside the ghost
        if (!isEcho) {
            addBoneLink(group, [0, 1.48, 0.01], [0, 0.92, 0], wireMat, jointMat, resourceId);
            addBoneLink(group, [-0.19, 1.41, 0], [0.19, 1.41, 0], wireMat, jointMat, resourceId);
        }
    } else if (kind === "vehicle") {
        // Low-poly wireframe SUV / sedan silhouette (aligned along +Z forward)
        addWirePart(
            group,
            new THREE.BoxGeometry(1.78, 0.56, 4.1),
            shellMat,
            wireMat,
            [0, 0.58, 0],
            [0, 0, 0],
            resourceId,
            15,
        );
        // Tapered greenhouse cabin
        addWirePart(
            group,
            new THREE.CylinderGeometry(0.88, 1.15, 0.52, 4),
            shellMat,
            wireMat,
            [0, 1.12, -0.18],
            [0, Math.PI / 4, 0],
            resourceId,
            12,
        );
        // 4 wireframe wheels
        const wheelCoords: Array<[number, number, number]> = [
            [-0.86, 0.34, 1.25],
            [0.86, 0.34, 1.25],
            [-0.86, 0.34, -1.25],
            [0.86, 0.34, -1.25],
        ];
        for (const wc of wheelCoords) {
            addWirePart(
                group,
                new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10),
                shellMat,
                wireMat,
                wc,
                [0, 0, Math.PI / 2],
                resourceId,
                22,
            );
        }
        // Subtle glowing headlight bar on front bumper
        if (!isEcho) {
            addBoneLink(group, [-0.68, 0.66, 2.07], [0.68, 0.66, 2.07], wireMat, jointMat, resourceId);
        }
    } else if (kind === "animal") {
        // Compact low-poly wireframe quadruped (dog/deer/fox)
        addWirePart(
            group,
            new THREE.BoxGeometry(0.24, 0.24, 0.56),
            shellMat,
            wireMat,
            [0, 0.4, 0],
            [0, 0, 0],
            resourceId,
        );
        addWirePart(
            group,
            new THREE.BoxGeometry(0.18, 0.18, 0.24),
            shellMat,
            wireMat,
            [0, 0.56, 0.34],
            [0.12, 0, 0],
            resourceId,
        );
        const legPos: Array<[number, number, number]> = [
            [-0.08, 0.16, 0.2],
            [0.08, 0.16, 0.2],
            [-0.08, 0.16, -0.2],
            [0.08, 0.16, -0.2],
        ];
        for (const lp of legPos) {
            addWirePart(
                group,
                new THREE.CylinderGeometry(0.028, 0.022, 0.32, 5),
                shellMat,
                wireMat,
                lp,
                [0, 0, 0],
                resourceId,
            );
        }
        addBoneLink(group, [0, 0.48, -0.28], [0, 0.62, -0.44], wireMat, jointMat, resourceId);
    } else if (kind === "package") {
        // Isometric wireframe delivery parcel box
        addWirePart(
            group,
            new THREE.BoxGeometry(0.44, 0.34, 0.38),
            shellMat,
            wireMat,
            [0, 0.19, 0],
            [0, 0.35, 0],
            resourceId,
            10,
        );
        if (!isEcho) {
            addBoneLink(group, [-0.22, 0.37, 0], [0.22, 0.37, 0], wireMat, jointMat, resourceId);
        }
    } else {
        // Generic motion: hovering holographic wireframe octahedron + outer gyro ring
        addWirePart(
            group,
            new THREE.OctahedronGeometry(0.26, 0),
            shellMat,
            wireMat,
            [0, 0.68, 0],
            [0, 0.4, 0],
            resourceId,
            8,
        );
        const gyro = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.012, 6, 24), jointMat);
        gyro.position.y = 0.68;
        gyro.rotation.x = Math.PI / 2.6;
        gyro.renderOrder = 6;
        if (resourceId) gyro.userData.twinPinResourceId = resourceId;
        group.add(gyro);
    }

    return { group, scanlineUniforms };
}

/** Computes a heading yaw (radians around glTF Y) from consecutive points or falls back to camera orientation */
export function computeGhostHeadingYaw(
    currentGltf: [number, number, number],
    prevGltf: [number, number, number] | null,
    fallbackCameraYawDeg?: number,
): number {
    if (prevGltf) {
        const dx = currentGltf[0] - prevGltf[0];
        const dz = currentGltf[2] - prevGltf[2];
        if (Math.hypot(dx, dz) > 0.25) {
            return Math.atan2(dx, dz);
        }
    }
    if (typeof fallbackCameraYawDeg === "number") {
        // Face generally toward the camera so the silhouette reads clearly
        return ((-fallbackCameraYawDeg + 180) * Math.PI) / 180;
    }
    return 0;
}
