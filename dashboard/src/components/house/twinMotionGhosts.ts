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
    /** Lightweight per-frame GPU-transform animator (stride gait, wheel spin, gyro orbit, materialize) */
    update: (timeSec: number, ageSec: number) => void;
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
        blending: THREE.NormalBlending,
        toneMapped: false,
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
                float fresnel = pow(max(0.0, 1.0 - abs(dot(normalize(vNormalW), normalize(vViewDir)))), 1.75);
                float scan = 0.5 + 0.5 * sin(vLocalY * 30.0 - uTime * 5.6);
                float sweep = smoothstep(0.76, 1.0, 0.5 + 0.5 * sin(vLocalY * 2.6 - uTime * 2.4));
                float alpha = clamp((0.30 + fresnel * 0.48 + scan * 0.12 + sweep * 0.28) * uOpacity, 0.0, 0.92);
                if (alpha < 0.01) discard;
                vec3 bright = mix(uColor, vec3(1.0), sweep * 0.45 + fresnel * 0.25);
                gl_FragColor = vec4(bright, alpha);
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
): THREE.Group {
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
    return part;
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
    const dir = new THREE.Vector3().subVectors(vb, va);
    const len = dir.length();
    if (len > 0.01) {
        const boneGeom = new THREE.CylinderGeometry(0.022, 0.022, len, 6);
        const bone = new THREE.Mesh(boneGeom, jointMat);
        bone.position.copy(va).addScaledVector(dir, 0.5);
        bone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        bone.renderOrder = 7;
        if (resourceId) bone.userData.twinPinResourceId = resourceId;
        parent.add(bone);
    }
    const lineGeom = new THREE.BufferGeometry().setFromPoints([va, vb]);
    const line = new THREE.Line(lineGeom, wireMat);
    line.renderOrder = 7;
    if (resourceId) line.userData.twinPinResourceId = resourceId;
    parent.add(line);

    for (const pt of [va, vb]) {
        const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.04, 0), jointMat);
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
    const animators: Array<(timeSec: number) => void> = [];

    const materializeUpdate = (timeSec: number, ageSec: number) => {
        if (!isEcho) {
            const t = Math.min(1, Math.max(0, ageSec / 0.38));
            const ease = 1 - Math.pow(1 - t, 3);
            group.scale.set(0.86 + 0.14 * ease, 0.08 + 0.92 * ease, 0.86 + 0.14 * ease);
        }
        for (const fn of animators) {
            fn(timeSec);
        }
    };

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
            if (!isEcho) {
                animators.push((t) => {
                    group.position.y = Math.sin(t * 2.4) * 0.014;
                });
            }
            return { group, scanlineUniforms, update: materializeUpdate };
        }

        // Sculpted Assassin's Creed Animus articulated humanoid wireframe + inner skeleton
        const bodyRoot = new THREE.Group();
        group.add(bodyRoot);

        // Head (faceted icosahedron)
        addWirePart(
            bodyRoot,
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
            bodyRoot,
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
            bodyRoot,
            new THREE.CylinderGeometry(0.14, 0.125, 0.18, 6),
            shellMat,
            wireMat,
            [0, 0.92, 0],
            [0, Math.PI / 6, 0],
            resourceId,
            15,
        );

        // Shoulder-pivoted articulated arms
        const leftArmPivot = new THREE.Group();
        leftArmPivot.position.set(-0.21, 1.41, 0);
        addWirePart(
            leftArmPivot,
            new THREE.CylinderGeometry(0.042, 0.036, 0.3, 5),
            shellMat,
            wireMat,
            [0, -0.15, 0],
            [0, 0, 0.08],
            resourceId,
        );
        addWirePart(
            leftArmPivot,
            new THREE.CylinderGeometry(0.035, 0.028, 0.28, 5),
            shellMat,
            wireMat,
            [-0.02, -0.4, 0.06],
            [-0.36, 0, 0.04],
            resourceId,
        );
        bodyRoot.add(leftArmPivot);

        const rightArmPivot = new THREE.Group();
        rightArmPivot.position.set(0.21, 1.41, 0);
        addWirePart(
            rightArmPivot,
            new THREE.CylinderGeometry(0.042, 0.036, 0.3, 5),
            shellMat,
            wireMat,
            [0, -0.15, 0],
            [0, 0, -0.08],
            resourceId,
        );
        addWirePart(
            rightArmPivot,
            new THREE.CylinderGeometry(0.035, 0.028, 0.28, 5),
            shellMat,
            wireMat,
            [0.02, -0.4, 0.06],
            [-0.36, 0, -0.04],
            resourceId,
        );
        bodyRoot.add(rightArmPivot);

        // Hip-pivoted articulated legs
        const leftLegPivot = new THREE.Group();
        leftLegPivot.position.set(-0.095, 0.88, 0);
        addWirePart(
            leftLegPivot,
            new THREE.CylinderGeometry(0.064, 0.05, 0.43, 5),
            shellMat,
            wireMat,
            [0, -0.22, 0],
            [0, 0, 0],
            resourceId,
        );
        addWirePart(
            leftLegPivot,
            new THREE.CylinderGeometry(0.048, 0.036, 0.44, 5),
            shellMat,
            wireMat,
            [0, -0.64, -0.03],
            [0.14, 0, 0],
            resourceId,
        );
        bodyRoot.add(leftLegPivot);

        const rightLegPivot = new THREE.Group();
        rightLegPivot.position.set(0.095, 0.88, 0);
        addWirePart(
            rightLegPivot,
            new THREE.CylinderGeometry(0.064, 0.05, 0.43, 5),
            shellMat,
            wireMat,
            [0, -0.22, 0],
            [0, 0, 0],
            resourceId,
        );
        addWirePart(
            rightLegPivot,
            new THREE.CylinderGeometry(0.048, 0.036, 0.44, 5),
            shellMat,
            wireMat,
            [0, -0.64, -0.03],
            [0.14, 0, 0],
            resourceId,
        );
        bodyRoot.add(rightLegPivot);

        // Set crisp default mid-stride pose (used statically for breadcrumb echoes!)
        leftLegPivot.rotation.x = -0.3;
        rightLegPivot.rotation.x = 0.3;
        leftArmPivot.rotation.x = 0.28;
        rightArmPivot.rotation.x = -0.28;

        // Crisp glowing skeletal spine & shoulder joint nodes inside the ghost
        if (!isEcho) {
            addBoneLink(bodyRoot, [0, 1.48, 0.01], [0, 0.92, 0], wireMat, jointMat, resourceId);
            addBoneLink(bodyRoot, [-0.19, 1.41, 0], [0.19, 1.41, 0], wireMat, jointMat, resourceId);
            // Smooth procedural holographic walking stride (60fps GPU transform only)
            animators.push((t) => {
                const stride = Math.sin(t * 4.4);
                leftLegPivot.rotation.x = stride * 0.42;
                rightLegPivot.rotation.x = -stride * 0.42;
                leftArmPivot.rotation.x = -stride * 0.36;
                rightArmPivot.rotation.x = stride * 0.36;
                bodyRoot.position.y = Math.abs(stride) * 0.036;
                bodyRoot.rotation.y = stride * 0.05;
            });
        }
    } else if (kind === "vehicle") {
        // Low-poly wireframe SUV / sedan silhouette (aligned along +Z forward)
        const chassis = new THREE.Group();
        group.add(chassis);
        addWirePart(
            chassis,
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
            chassis,
            new THREE.CylinderGeometry(0.88, 1.15, 0.52, 4),
            shellMat,
            wireMat,
            [0, 1.12, -0.18],
            [0, Math.PI / 4, 0],
            resourceId,
            12,
        );
        // 4 spinning wireframe wheels
        const wheelCoords: Array<[number, number, number]> = [
            [-0.86, 0.34, 1.25],
            [0.86, 0.34, 1.25],
            [-0.86, 0.34, -1.25],
            [0.86, 0.34, -1.25],
        ];
        const wheels: THREE.Group[] = [];
        for (const wc of wheelCoords) {
            const w = addWirePart(
                group,
                new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10),
                shellMat,
                wireMat,
                wc,
                [0, 0, Math.PI / 2],
                resourceId,
                22,
            );
            wheels.push(w);
        }
        // Subtle glowing headlight bar on front bumper
        if (!isEcho) {
            addBoneLink(chassis, [-0.68, 0.66, 2.07], [0.68, 0.66, 2.07], wireMat, jointMat, resourceId);
            animators.push((t) => {
                chassis.position.y = Math.sin(t * 7.0) * 0.009;
                for (const w of wheels) {
                    w.rotation.x = t * 5.0;
                }
            });
        }
    } else if (kind === "animal") {
        // Compact low-poly wireframe quadruped (dog/deer/fox)
        const animalBody = new THREE.Group();
        group.add(animalBody);
        addWirePart(
            animalBody,
            new THREE.BoxGeometry(0.24, 0.24, 0.56),
            shellMat,
            wireMat,
            [0, 0.4, 0],
            [0, 0, 0],
            resourceId,
        );
        addWirePart(
            animalBody,
            new THREE.BoxGeometry(0.18, 0.18, 0.24),
            shellMat,
            wireMat,
            [0, 0.56, 0.34],
            [0.12, 0, 0],
            resourceId,
        );
        const legCoords: Array<[number, number, number, number]> = [
            [-0.08, 0.32, 0.2, 1],
            [0.08, 0.32, 0.2, -1],
            [-0.08, 0.32, -0.2, -1],
            [0.08, 0.32, -0.2, 1],
        ];
        const legPivots: Array<{ pivot: THREE.Group; phase: number }> = [];
        for (const [lx, ly, lz, phase] of legCoords) {
            const pivot = new THREE.Group();
            pivot.position.set(lx, ly, lz);
            addWirePart(
                pivot,
                new THREE.CylinderGeometry(0.028, 0.022, 0.32, 5),
                shellMat,
                wireMat,
                [0, -0.16, 0],
                [0, 0, 0],
                resourceId,
            );
            animalBody.add(pivot);
            legPivots.push({ pivot, phase });
        }
        addBoneLink(animalBody, [0, 0.48, -0.28], [0, 0.62, -0.44], wireMat, jointMat, resourceId);
        if (!isEcho) {
            animators.push((t) => {
                const trot = Math.sin(t * 6.4);
                for (const lp of legPivots) {
                    lp.pivot.rotation.x = trot * 0.38 * lp.phase;
                }
                animalBody.position.y = Math.abs(trot) * 0.025;
            });
        }
    } else if (kind === "package") {
        // Isometric wireframe delivery parcel box
        const parcel = addWirePart(
            group,
            new THREE.BoxGeometry(0.44, 0.34, 0.38),
            shellMat,
            wireMat,
            [0, 0.22, 0],
            [0, 0.35, 0],
            resourceId,
            10,
        );
        if (!isEcho) {
            addBoneLink(parcel, [-0.22, 0.18, 0], [0.22, 0.18, 0], wireMat, jointMat, resourceId);
            animators.push((t) => {
                parcel.position.y = 0.22 + Math.sin(t * 2.4) * 0.035;
                parcel.rotation.y = 0.35 + t * 0.65;
            });
        }
    } else {
        // Generic motion: tall animated holographic radar column + dual counter-rotating gyro rings + hovering prism
        const column = addWirePart(
            group,
            new THREE.CylinderGeometry(0.16, 0.24, 1.15, 6, 1, true),
            shellMat,
            wireMat,
            [0, 0.6, 0],
            [0, 0, 0],
            resourceId,
            12,
        );
        const prism = addWirePart(
            group,
            new THREE.OctahedronGeometry(0.28, 0),
            shellMat,
            wireMat,
            [0, 0.92, 0],
            [0, 0.4, 0],
            resourceId,
            8,
        );
        const gyroA = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.016, 6, 28), jointMat);
        gyroA.position.y = 0.92;
        gyroA.rotation.x = Math.PI / 2.6;
        gyroA.renderOrder = 6;
        if (resourceId) gyroA.userData.twinPinResourceId = resourceId;
        group.add(gyroA);

        const gyroB = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.014, 6, 24), jointMat);
        gyroB.position.y = 0.92;
        gyroB.rotation.y = Math.PI / 3;
        gyroB.renderOrder = 6;
        if (resourceId) gyroB.userData.twinPinResourceId = resourceId;
        group.add(gyroB);

        if (!isEcho) {
            animators.push((t) => {
                column.rotation.y = t * 0.65;
                prism.position.y = 0.92 + Math.sin(t * 2.8) * 0.07;
                prism.rotation.y = t * 1.6;
                gyroA.position.y = prism.position.y;
                gyroA.rotation.z = -t * 1.9;
                gyroA.rotation.x = Math.PI / 2.6 + Math.sin(t * 1.4) * 0.35;
                gyroB.position.y = prism.position.y;
                gyroB.rotation.x = t * 1.7;
                gyroB.rotation.z = Math.cos(t * 1.3) * 0.4;
            });
        }
    }

    return { group, scanlineUniforms, update: materializeUpdate };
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
