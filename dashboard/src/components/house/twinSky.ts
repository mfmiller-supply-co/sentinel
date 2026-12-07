import * as THREE from "three";
import type { TwinAtmosphereState, TwinSkyPhase, TwinWeatherKind } from "./twinAtmosphere";

const HOUSE_CENTER = new THREE.Vector3(13.1, 2.0, -4.5);
const SKY_RADIUS = 235;
const SUN_DIST = 202;
const MOON_DIST = 192;
const STAR_RADIUS = 216;
const DEG2RAD = Math.PI / 180;

interface NamedStar {
    raHours: number;
    decDeg: number;
    mag: number;
    colorHex: string;
}

/** Real J2000 bright stars & iconic constellations (Northern & equatorial skies) */
const CONSTELLATION_STARS: Record<string, NamedStar> = {
    // Ursa Major (Big Dipper)
    dubhe: { raHours: 11.062, decDeg: 61.751, mag: 1.8, colorHex: "#ffd9a8" },
    merak: { raHours: 11.031, decDeg: 56.382, mag: 2.4, colorHex: "#e6f0ff" },
    phecda: { raHours: 11.897, decDeg: 53.695, mag: 2.4, colorHex: "#e8f2ff" },
    megrez: { raHours: 12.257, decDeg: 57.033, mag: 3.3, colorHex: "#f0f5ff" },
    alioth: { raHours: 12.9, decDeg: 55.96, mag: 1.8, colorHex: "#e8f1ff" },
    mizar: { raHours: 13.399, decDeg: 54.925, mag: 2.2, colorHex: "#ebf3ff" },
    alkaid: { raHours: 13.792, decDeg: 49.313, mag: 1.9, colorHex: "#cfe2ff" },
    // Ursa Minor (Polaris + Little Dipper)
    polaris: { raHours: 2.53, decDeg: 89.264, mag: 2.0, colorHex: "#fff2cc" },
    yildun: { raHours: 17.537, decDeg: 86.586, mag: 4.3, colorHex: "#e8f1ff" },
    eps_umi: { raHours: 16.766, decDeg: 82.037, mag: 4.2, colorHex: "#ffe6b8" },
    zeta_umi: { raHours: 15.734, decDeg: 77.794, mag: 4.3, colorHex: "#eef4ff" },
    kochab: { raHours: 14.845, decDeg: 74.156, mag: 2.1, colorHex: "#ffcc94" },
    pherkad: { raHours: 15.345, decDeg: 71.834, mag: 3.0, colorHex: "#e6f0ff" },
    // Orion
    betelgeuse: { raHours: 5.919, decDeg: 7.407, mag: 0.5, colorHex: "#ff9e6b" },
    bellatrix: { raHours: 5.419, decDeg: 6.35, mag: 1.6, colorHex: "#c9e0ff" },
    mintaka: { raHours: 5.533, decDeg: -0.299, mag: 2.2, colorHex: "#cde3ff" },
    alnilam: { raHours: 5.603, decDeg: -1.202, mag: 1.7, colorHex: "#cbe2ff" },
    alnitak: { raHours: 5.679, decDeg: -1.943, mag: 1.8, colorHex: "#cde3ff" },
    rigel: { raHours: 5.242, decDeg: -8.202, mag: 0.2, colorHex: "#c4dcff" },
    saiph: { raHours: 5.796, decDeg: -9.67, mag: 2.1, colorHex: "#cce0ff" },
    // Cassiopeia
    caph: { raHours: 0.153, decDeg: 59.15, mag: 2.3, colorHex: "#fff3d6" },
    schedar: { raHours: 0.675, decDeg: 56.537, mag: 2.2, colorHex: "#ffd29e" },
    gamma_cas: { raHours: 0.945, decDeg: 60.717, mag: 2.4, colorHex: "#cce2ff" },
    ruchbah: { raHours: 1.43, decDeg: 60.235, mag: 2.7, colorHex: "#e8f2ff" },
    segin: { raHours: 1.907, decDeg: 63.67, mag: 3.4, colorHex: "#d3e5ff" },
    // Cygnus (Northern Cross)
    deneb: { raHours: 20.69, decDeg: 45.28, mag: 1.3, colorHex: "#e6f2ff" },
    sadr: { raHours: 20.37, decDeg: 40.257, mag: 2.2, colorHex: "#fff0cc" },
    gienah_cyg: { raHours: 20.77, decDeg: 33.97, mag: 2.5, colorHex: "#ffd9a8" },
    delta_cyg: { raHours: 19.75, decDeg: 45.131, mag: 2.9, colorHex: "#e6f0ff" },
    albireo: { raHours: 19.512, decDeg: 27.96, mag: 3.1, colorHex: "#ffd79c" },
    // Notable 1st-magnitude beacon stars
    sirius: { raHours: 6.752, decDeg: -16.716, mag: -1.4, colorHex: "#d6ebff" },
    vega: { raHours: 18.616, decDeg: 38.784, mag: 0.0, colorHex: "#dbeeff" },
    altair: { raHours: 19.846, decDeg: 8.868, mag: 0.8, colorHex: "#eef5ff" },
    arcturus: { raHours: 14.261, decDeg: 19.182, mag: -0.05, colorHex: "#ffc88a" },
    capella: { raHours: 5.278, decDeg: 45.998, mag: 0.1, colorHex: "#ffebb5" },
    procyon: { raHours: 7.655, decDeg: 5.225, mag: 0.4, colorHex: "#fff4d9" },
    aldebaran: { raHours: 4.599, decDeg: 16.509, mag: 0.9, colorHex: "#ffb57a" },
    antares: { raHours: 16.49, decDeg: -26.432, mag: 1.0, colorHex: "#ff8c66" },
    spica: { raHours: 13.42, decDeg: -11.161, mag: 1.0, colorHex: "#cbe2ff" },
    regulus: { raHours: 10.139, decDeg: 11.967, mag: 1.4, colorHex: "#d4e6ff" },
};

const CONSTELLATION_LINES: ReadonlyArray<[string, string]> = [
    // Big Dipper
    ["dubhe", "merak"],
    ["merak", "phecda"],
    ["phecda", "megrez"],
    ["megrez", "dubhe"],
    ["megrez", "alioth"],
    ["alioth", "mizar"],
    ["mizar", "alkaid"],
    // Little Dipper
    ["polaris", "yildun"],
    ["yildun", "eps_umi"],
    ["eps_umi", "zeta_umi"],
    ["zeta_umi", "kochab"],
    ["kochab", "pherkad"],
    ["pherkad", "zeta_umi"],
    // Orion
    ["betelgeuse", "bellatrix"],
    ["bellatrix", "mintaka"],
    ["mintaka", "alnilam"],
    ["alnilam", "alnitak"],
    ["alnitak", "betelgeuse"],
    ["mintaka", "rigel"],
    ["alnitak", "saiph"],
    ["rigel", "saiph"],
    // Cassiopeia
    ["caph", "schedar"],
    ["schedar", "gamma_cas"],
    ["gamma_cas", "ruchbah"],
    ["ruchbah", "segin"],
    // Cygnus
    ["deneb", "sadr"],
    ["sadr", "albireo"],
    ["delta_cyg", "sadr"],
    ["sadr", "gienah_cyg"],
];

function altAzToDir(altDeg: number, azDeg: number, out: THREE.Vector3): THREE.Vector3 {
    const altRad = altDeg * DEG2RAD;
    const azRad = azDeg * DEG2RAD;
    const cosAlt = Math.cos(altRad);
    // glTF convention: +X = East, +Y = Up, -Z = North
    return out.set(cosAlt * Math.sin(azRad), Math.sin(altRad), -cosAlt * Math.cos(azRad)).normalize();
}

function equatorialToUnitVec(raHours: number, decDeg: number): THREE.Vector3 {
    const raRad = raHours * 15 * DEG2RAD;
    const decRad = decDeg * DEG2RAD;
    const cosDec = Math.cos(decRad);
    return new THREE.Vector3(cosDec * Math.sin(raRad), Math.sin(decRad), cosDec * Math.cos(raRad));
}

/** Deterministic PRNG (Mulberry32) so starfield & clouds are repeatable without flicker */
function createSeededRandom(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function makeRadialGlowTexture(stops: ReadonlyArray<[number, string]>): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
        for (const [offset, color] of stops) {
            grad.addColorStop(offset, color);
        }
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 128, 128);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

function makeCloudPuffTexture(variantSeed: number): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const rng = createSeededRandom(variantSeed);
        ctx.clearRect(0, 0, 256, 128);
        // Layered cumulus puffs with flat-ish sunlit base and billowy crown
        const puffs = [
            { x: 128, y: 62, rx: 56, ry: 34, a: 0.55 },
            { x: 86, y: 72, rx: 46, ry: 27, a: 0.48 },
            { x: 170, y: 72, rx: 48, ry: 27, a: 0.48 },
            { x: 108, y: 50, rx: 38, ry: 28, a: 0.52 },
            { x: 150, y: 52, rx: 36, ry: 26, a: 0.5 },
            { x: 56, y: 80, rx: 34, ry: 20, a: 0.36 },
            { x: 202, y: 80, rx: 34, ry: 20, a: 0.36 },
        ];
        for (const p of puffs) {
            const jx = p.x + (rng() - 0.5) * 14;
            const jy = p.y + (rng() - 0.5) * 8;
            const r = Math.max(p.rx, p.ry);
            ctx.save();
            ctx.translate(jx, jy);
            ctx.scale(p.rx / r, p.ry / r);
            const g = ctx.createRadialGradient(0, -r * 0.12, r * 0.08, 0, 0, r);
            g.addColorStop(0, `rgba(255,255,255,${p.a.toFixed(2)})`);
            g.addColorStop(0.55, `rgba(246,249,255,${(p.a * 0.65).toFixed(2)})`);
            g.addColorStop(1, "rgba(240,245,255,0)");
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

function makeLunarSurfaceTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const cx = size / 2;
        const cy = size / 2;
        const r = size / 2;
        // Pale silvery regolith base
        const base = ctx.createRadialGradient(cx - 18, cy - 18, 12, cx, cy, r);
        base.addColorStop(0, "#f2f1ec");
        base.addColorStop(0.75, "#dad8d0");
        base.addColorStop(1, "#b7b5ac");
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, size, size);

        // Recognizable lunar maria (dark basaltic plains)
        const maria = [
            { x: 0.34, y: 0.36, rx: 0.21, ry: 0.18, a: 0.32 }, // Mare Imbrium
            { x: 0.25, y: 0.53, rx: 0.16, ry: 0.22, a: 0.28 }, // Oceanus Procellarum
            { x: 0.56, y: 0.37, rx: 0.14, ry: 0.13, a: 0.28 }, // Mare Serenitatis
            { x: 0.64, y: 0.52, rx: 0.15, ry: 0.12, a: 0.3 }, // Mare Tranquillitatis
            { x: 0.72, y: 0.63, rx: 0.1, ry: 0.1, a: 0.24 }, // Mare Fecunditatis
            { x: 0.45, y: 0.63, rx: 0.12, ry: 0.1, a: 0.22 }, // Mare Nubium
            { x: 0.76, y: 0.42, rx: 0.08, ry: 0.07, a: 0.26 }, // Mare Crisium
        ];
        for (const m of maria) {
            ctx.save();
            ctx.translate(m.x * size, m.y * size);
            ctx.scale(1, m.ry / m.rx);
            const g = ctx.createRadialGradient(0, 0, 2, 0, 0, m.rx * size);
            g.addColorStop(0, `rgba(78,82,92,${m.a})`);
            g.addColorStop(0.7, `rgba(92,96,106,${m.a * 0.55})`);
            g.addColorStop(1, "rgba(92,96,106,0)");
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, m.rx * size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        // Subtle seeded impact craters & bright Tycho rays
        const rng = createSeededRandom(19690720);
        for (let i = 0; i < 65; i += 1) {
            const px = (0.14 + rng() * 0.72) * size;
            const py = (0.14 + rng() * 0.72) * size;
            const cr = 2 + rng() * 7;
            ctx.fillStyle = `rgba(90,92,98,${(0.08 + rng() * 0.14).toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(px, py, cr, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = `rgba(255,255,250,${(0.08 + rng() * 0.12).toFixed(2)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(px - 0.8, py - 0.8, cr * 0.85, 0, Math.PI * 2);
            ctx.stroke();
        }
        // Bright highland crater Tycho near south limb
        const tycho = ctx.createRadialGradient(size * 0.46, size * 0.78, 1, size * 0.46, size * 0.78, 22);
        tycho.addColorStop(0, "rgba(255,255,252,0.55)");
        tycho.addColorStop(0.3, "rgba(245,245,240,0.22)");
        tycho.addColorStop(1, "rgba(245,245,240,0)");
        ctx.fillStyle = tycho;
        ctx.beginPath();
        ctx.arc(size * 0.46, size * 0.78, 22, 0, Math.PI * 2);
        ctx.fill();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

interface CloudSlot {
    sprite: THREE.Sprite;
    material: THREE.SpriteMaterial;
    angle: number;
    radius: number;
    height: number;
    driftSpeed: number;
    baseOpacity: number;
    threshold: number;
}

/**
 * Astronomically accurate 3D celestial sky dome for the Digital Twin:
 * - Atmospheric gradient sky dome with Mie solar/lunar scattering
 * - Real-position Sun disc + corona glow
 * - Real-position Moon with accurate lunar phase terminator shader & procedural maria/craters
 * - Geographically & sidereally oriented starfield, real constellations & Milky Way band
 * - Weather-responsive drifting 3D cloud deck
 *
 * Airspace layer convention for future FlightRadar / ADS-B aircraft overlays:
 *   House diorama: y = 0..10m | Clouds: y = 44..72m | Celestial sphere: r = 192..235m
 */
export class TwinSkyRig {
    public readonly group = new THREE.Group();

    private readonly skyMat: THREE.ShaderMaterial;
    private readonly sunSprite: THREE.Sprite;
    private readonly sunMat: THREE.SpriteMaterial;
    private readonly moonMesh: THREE.Mesh;
    private readonly moonMat: THREE.ShaderMaterial;
    private readonly moonHaloSprite: THREE.Sprite;
    private readonly moonHaloMat: THREE.SpriteMaterial;
    private readonly celestialGroup = new THREE.Group();
    private readonly starsMat: THREE.ShaderMaterial;
    private readonly constellationMat: THREE.LineBasicMaterial;
    private readonly cloudsGroup = new THREE.Group();
    private readonly cloudSlots: CloudSlot[] = [];
    private readonly ownedTextures: THREE.Texture[] = [];

    private readonly tmpSunDir = new THREE.Vector3();
    private readonly tmpMoonDir = new THREE.Vector3();
    private readonly basisEx = new THREE.Vector3();
    private readonly basisEy = new THREE.Vector3();
    private readonly basisEz = new THREE.Vector3();
    private readonly rotMat = new THREE.Matrix4();

    private lastDriftMs = 0;

    constructor() {
        this.group.name = "twin:celestial_sky";
        this.group.position.copy(HOUSE_CENTER);
        this.group.visible = false;

        // 1. Atmospheric Gradient Sky Dome Shader
        const skyGeom = new THREE.SphereGeometry(SKY_RADIUS, 40, 24);
        this.skyMat = new THREE.ShaderMaterial({
            side: THREE.BackSide,
            depthWrite: false,
            fog: false,
            uniforms: {
                uZenithColor: { value: new THREE.Color("#22498a") },
                uHorizonColor: { value: new THREE.Color("#8fb8e6") },
                uGroundColor: { value: new THREE.Color("#232d3d") },
                uSunDir: { value: new THREE.Vector3(0.4, 0.5, -0.7).normalize() },
                uSunGlowColor: { value: new THREE.Color("#ffcf99") },
                uSunGlowStrength: { value: 0.45 },
                uMoonDir: { value: new THREE.Vector3(-0.4, 0.5, 0.7).normalize() },
                uMoonGlowStrength: { value: 0.12 },
            },
            vertexShader: /* glsl */ `
                varying vec3 vLocalDir;
                void main() {
                    vLocalDir = normalize(position);
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                }
            `,
            fragmentShader: /* glsl */ `
                uniform vec3 uZenithColor;
                uniform vec3 uHorizonColor;
                uniform vec3 uGroundColor;
                uniform vec3 uSunDir;
                uniform vec3 uSunGlowColor;
                uniform float uSunGlowStrength;
                uniform vec3 uMoonDir;
                uniform float uMoonGlowStrength;
                varying vec3 vLocalDir;

                void main() {
                    vec3 d = normalize(vLocalDir);
                    float h = d.y;
                    vec3 col;
                    if (h >= 0.0) {
                        float t = pow(clamp(h, 0.0, 1.0), 0.55);
                        col = mix(uHorizonColor, uZenithColor, t);
                    } else {
                        float t = clamp(-h * 4.0, 0.0, 1.0);
                        col = mix(uHorizonColor, uGroundColor, t);
                    }

                    // Solar horizon & Mie scattering glow
                    float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
                    float horizonBand = exp(-abs(h) * 7.5);
                    float sunGlow = pow(sunDot, 12.0) * 0.55 + pow(sunDot, 3.0) * horizonBand * 0.48;
                    col += uSunGlowColor * sunGlow * uSunGlowStrength;

                    // Subtle cool lunar scattering glow at night
                    float moonDot = max(dot(d, normalize(uMoonDir)), 0.0);
                    col += vec3(0.55, 0.70, 1.0) * pow(moonDot, 18.0) * uMoonGlowStrength;

                    gl_FragColor = vec4(col, 1.0);
                }
            `,
        });
        const skyDome = new THREE.Mesh(skyGeom, this.skyMat);
        skyDome.renderOrder = -20;
        skyDome.frustumCulled = false;
        this.group.add(skyDome);

        // 2. Accurate Equatorial Starfield + Milky Way + Iconic Constellations
        this.starsMat = this.buildStarfield();
        this.constellationMat = this.buildConstellations();
        this.celestialGroup.renderOrder = -15;
        this.group.add(this.celestialGroup);

        // 3. Real-Position Sun Disc + Corona
        const sunTex = makeRadialGlowTexture([
            [0.0, "rgba(255,255,248,1.0)"],
            [0.18, "rgba(255,246,214,0.95)"],
            [0.36, "rgba(255,214,142,0.45)"],
            [0.68, "rgba(255,176,92,0.12)"],
            [1.0, "rgba(255,160,80,0.0)"],
        ]);
        this.ownedTextures.push(sunTex);
        this.sunMat = new THREE.SpriteMaterial({
            map: sunTex,
            color: 0xffffff,
            transparent: true,
            opacity: 1,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
        });
        this.sunSprite = new THREE.Sprite(this.sunMat);
        this.sunSprite.scale.set(32, 32, 1);
        this.sunSprite.renderOrder = -12;
        this.group.add(this.sunSprite);

        // 4. Accurate Moon with Real Lunar Phase Terminator Shader + Craters + Halo
        const moonHaloTex = makeRadialGlowTexture([
            [0.0, "rgba(210,228,255,0.55)"],
            [0.32, "rgba(175,205,255,0.22)"],
            [0.7, "rgba(130,170,240,0.05)"],
            [1.0, "rgba(110,150,230,0.0)"],
        ]);
        this.ownedTextures.push(moonHaloTex);
        this.moonHaloMat = new THREE.SpriteMaterial({
            map: moonHaloTex,
            transparent: true,
            opacity: 0.65,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
        });
        this.moonHaloSprite = new THREE.Sprite(this.moonHaloMat);
        this.moonHaloSprite.scale.set(34, 34, 1);
        this.moonHaloSprite.renderOrder = -11;
        this.group.add(this.moonHaloSprite);

        const moonTex = makeLunarSurfaceTexture();
        this.ownedTextures.push(moonTex);
        this.moonMat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            fog: false,
            uniforms: {
                uMap: { value: moonTex },
                uPhase: { value: 0.5 },
                uHemiFlip: { value: 1.0 },
                uOpacity: { value: 1.0 },
                uEarthshine: { value: 0.09 },
            },
            vertexShader: /* glsl */ `
                varying vec2 vUv;
                void main() {
                    vUv = uv;
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                }
            `,
            fragmentShader: /* glsl */ `
                uniform sampler2D uMap;
                uniform float uPhase;
                uniform float uHemiFlip;
                uniform float uOpacity;
                uniform float uEarthshine;
                varying vec2 vUv;

                void main() {
                    vec2 p = vUv * 2.0 - 1.0;
                    float r2 = dot(p, p);
                    if (r2 > 1.0) discard;
                    float edgeAlpha = smoothstep(1.0, 0.92, r2);

                    vec3 normal = vec3(p.x * uHemiFlip, p.y, sqrt(max(0.0, 1.0 - r2)));
                    float phi = uPhase * 6.28318530718;
                    vec3 lightDir = normalize(vec3(sin(phi), 0.08, -cos(phi)));
                    float ndl = dot(normal, lightDir);
                    float lit = smoothstep(-0.07, 0.14, ndl);

                    vec3 albedo = texture2D(uMap, vUv).rgb;
                    vec3 litColor = albedo * vec3(1.02, 1.01, 0.97) * (0.78 + 0.35 * max(ndl, 0.0));
                    vec3 darkColor = albedo * vec3(0.45, 0.55, 0.78) * uEarthshine;
                    vec3 finalCol = mix(darkColor, litColor, lit);

                    // During daytime (low earthshine), only show the illuminated crescent cleanly
                    float discAlpha = mix(max(lit, uEarthshine * 3.5), 1.0, smoothstep(0.02, 0.07, uEarthshine));
                    gl_FragColor = vec4(finalCol, edgeAlpha * clamp(discAlpha, 0.0, 1.0) * uOpacity);
                }
            `,
        });
        this.moonMesh = new THREE.Mesh(new THREE.PlaneGeometry(13.5, 13.5), this.moonMat);
        this.moonMesh.renderOrder = -10;
        this.group.add(this.moonMesh);

        // 5. Weather-Responsive Drifting 3D Cloud Canopy
        this.buildClouds();
        this.group.add(this.cloudsGroup);
    }

    private buildStarfield(): THREE.ShaderMaterial {
        const rng = createSeededRandom(20261207);
        const bgCount = 1150;
        const milkyWayCount = 480;
        const namedList = Object.values(CONSTELLATION_STARS);
        const total = bgCount + milkyWayCount + namedList.length;

        const positions = new Float32Array(total * 3);
        const colors = new Float32Array(total * 3);
        const sizes = new Float32Array(total);
        const phases = new Float32Array(total);

        const spectralPalette = [
            new THREE.Color("#bfd9ff"),
            new THREE.Color("#dcebff"),
            new THREE.Color("#ffffff"),
            new THREE.Color("#fff5dd"),
            new THREE.Color("#ffd8a8"),
            new THREE.Color("#ffb685"),
        ];

        let idx = 0;
        const pushStar = (dir: THREE.Vector3, color: THREE.Color, size: number, phase: number) => {
            positions[idx * 3] = dir.x * STAR_RADIUS;
            positions[idx * 3 + 1] = dir.y * STAR_RADIUS;
            positions[idx * 3 + 2] = dir.z * STAR_RADIUS;
            colors[idx * 3] = color.r;
            colors[idx * 3 + 1] = color.g;
            colors[idx * 3 + 2] = color.b;
            sizes[idx] = size;
            phases[idx] = phase;
            idx += 1;
        };

        // Named bright stars & constellation anchors
        const tmpColor = new THREE.Color();
        for (const s of namedList) {
            const dir = equatorialToUnitVec(s.raHours, s.decDeg);
            tmpColor.set(s.colorHex);
            const size = Math.max(2.6, Math.min(6.4, 5.2 - s.mag * 0.72));
            pushStar(dir, tmpColor, size, rng() * Math.PI * 2);
        }

        // Uniform celestial background stars with power-law magnitude distribution
        for (let i = 0; i < bgCount; i += 1) {
            const u = rng() * 2 - 1;
            const theta = rng() * Math.PI * 2;
            const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));
            const dir = new THREE.Vector3(sinPhi * Math.cos(theta), u, sinPhi * Math.sin(theta));
            const col = spectralPalette[Math.floor(rng() * spectralPalette.length)] ?? spectralPalette[2]!;
            const brightRoll = Math.pow(rng(), 3.2);
            const size = 1.25 + brightRoll * 2.75;
            pushStar(dir, col, size, rng() * Math.PI * 2);
        }

        // Milky Way Galactic Band (Galactic North Pole: RA 192.86°, Dec +27.13°)
        const gnp = equatorialToUnitVec(192.86 / 15, 27.13).normalize();
        const gRef = new THREE.Vector3(0, 1, 0);
        const gU = new THREE.Vector3().crossVectors(gnp, gRef).normalize();
        const gV = new THREE.Vector3().crossVectors(gnp, gU).normalize();
        const mwColor = new THREE.Color("#c8dcff");
        for (let i = 0; i < milkyWayCount; i += 1) {
            const lon = rng() * Math.PI * 2;
            // Gaussian-like spread around galactic plane (~±11°)
            const lat = ((rng() + rng() + rng()) / 3 - 0.5) * 0.36;
            const cosLat = Math.cos(lat);
            const dir = new THREE.Vector3()
                .addScaledVector(gU, cosLat * Math.cos(lon))
                .addScaledVector(gV, cosLat * Math.sin(lon))
                .addScaledVector(gnp, Math.sin(lat))
                .normalize();
            const size = 1.1 + Math.pow(rng(), 2.2) * 1.8;
            pushStar(dir, mwColor, size, rng() * Math.PI * 2);
        }

        const geom = new THREE.BufferGeometry();
        geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geom.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
        geom.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
        geom.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));

        const mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            fog: false,
            blending: THREE.AdditiveBlending,
            uniforms: {
                uVisibility: { value: 0 },
                uTime: { value: 0 },
                uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
            },
            vertexShader: /* glsl */ `
                attribute vec3 aColor;
                attribute float aSize;
                attribute float aPhase;
                uniform float uTime;
                uniform float uPixelRatio;
                varying vec3 vColor;
                varying float vAlpha;

                void main() {
                    vec4 worldPos = modelMatrix * vec4(position, 1.0);
                    float elev = worldPos.y - 2.0;
                    // Smoothly hide stars below the horizon while keeping low-elevation sky stars crisp above the roofline
                    float horizonFade = smoothstep(-1.0, 7.0, elev);
                    float twinkle = 0.78 + 0.22 * sin(uTime * 2.1 + aPhase);
                    vColor = aColor;
                    vAlpha = horizonFade * twinkle;
                    gl_PointSize = aSize * uPixelRatio * 1.15;
                    gl_Position = projectionMatrix * viewMatrix * worldPos;
                }
            `,
            fragmentShader: /* glsl */ `
                uniform float uVisibility;
                varying vec3 vColor;
                varying float vAlpha;

                void main() {
                    vec2 c = gl_PointCoord * 2.0 - 1.0;
                    float d2 = dot(c, c);
                    if (d2 > 1.0) discard;
                    float core = exp(-d2 * 4.2);
                    float a = core * vAlpha * uVisibility;
                    if (a < 0.01) discard;
                    gl_FragColor = vec4(vColor, a);
                }
            `,
        });

        const points = new THREE.Points(geom, mat);
        points.frustumCulled = false;
        this.celestialGroup.add(points);
        return mat;
    }

    private buildConstellations(): THREE.LineBasicMaterial {
        const verts: number[] = [];
        for (const [aKey, bKey] of CONSTELLATION_LINES) {
            const a = CONSTELLATION_STARS[aKey];
            const b = CONSTELLATION_STARS[bKey];
            if (!a || !b) continue;
            const va = equatorialToUnitVec(a.raHours, a.decDeg).multiplyScalar(STAR_RADIUS - 0.5);
            const vb = equatorialToUnitVec(b.raHours, b.decDeg).multiplyScalar(STAR_RADIUS - 0.5);
            verts.push(va.x, va.y, va.z, vb.x, vb.y, vb.z);
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
        const mat = new THREE.LineBasicMaterial({
            color: 0x8bb4f8,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            fog: false,
        });
        const lines = new THREE.LineSegments(geom, mat);
        lines.frustumCulled = false;
        this.celestialGroup.add(lines);
        return mat;
    }

    private buildClouds(): void {
        const textures = [makeCloudPuffTexture(101), makeCloudPuffTexture(202), makeCloudPuffTexture(303)];
        this.ownedTextures.push(...textures);

        const rng = createSeededRandom(424242);
        const totalSlots = 36;
        for (let i = 0; i < totalSlots; i += 1) {
            const tex = textures[i % textures.length]!;
            const mat = new THREE.SpriteMaterial({
                map: tex,
                color: 0xffffff,
                transparent: true,
                opacity: 0,
                depthWrite: false,
                fog: false,
            });
            const sprite = new THREE.Sprite(mat);
            const angle = (i / totalSlots) * Math.PI * 2 + (rng() - 0.5) * 0.35;
            const radius = 58 + rng() * 96;
            const height = 42 + rng() * 28;
            const scaleW = 30 + rng() * 34;
            const scaleH = scaleW * (0.42 + rng() * 0.14);
            sprite.scale.set(scaleW, scaleH, 1);
            sprite.position.set(Math.cos(angle) * radius, height, Math.sin(angle) * radius);
            sprite.renderOrder = -6;
            this.cloudsGroup.add(sprite);

            this.cloudSlots.push({
                sprite,
                material: mat,
                angle,
                radius,
                height,
                driftSpeed: 0.0045 + rng() * 0.0065,
                baseOpacity: 0.34 + rng() * 0.32,
                threshold: i / totalSlots,
            });
        }
    }

    public setVisible(visible: boolean): void {
        this.group.visible = visible;
    }

    public applyAtmosphere(atm: TwinAtmosphereState): void {
        // 1. Orient Celestial Sphere accurately from observer latitude & Local Sidereal Time
        const latRad = atm.latitudeDeg * DEG2RAD;
        const lstRad = atm.lstDeg * DEG2RAD;
        const sinLat = Math.sin(latRad);
        const cosLat = Math.cos(latRad);
        const sinLst = Math.sin(lstRad);
        const cosLst = Math.cos(lstRad);

        // NCP = (0, sinLat, -cosLat), EqMeridian = (0, cosLat, sinLat), EqEast = (1, 0, 0)
        this.basisEy.set(0, sinLat, -cosLat);
        this.basisEz.set(-sinLst, cosLat * cosLst, sinLat * cosLst);
        this.basisEx.set(cosLst, cosLat * sinLst, sinLat * sinLst);
        this.rotMat.makeBasis(this.basisEx, this.basisEy, this.basisEz);
        this.celestialGroup.quaternion.setFromRotationMatrix(this.rotMat);

        // 2. Sky Dome Gradient Colors by phase & weather
        const palette = skyGradientForPhase(atm.phase, atm.weather);
        (this.skyMat.uniforms.uZenithColor!.value as THREE.Color).set(palette.zenith);
        (this.skyMat.uniforms.uHorizonColor!.value as THREE.Color).set(palette.horizon);
        (this.skyMat.uniforms.uGroundColor!.value as THREE.Color).set(palette.ground);
        (this.skyMat.uniforms.uSunGlowColor!.value as THREE.Color).set(palette.sunGlow);

        const sunDir = altAzToDir(atm.sunAltDeg, atm.sunAzDeg, this.tmpSunDir);
        (this.skyMat.uniforms.uSunDir!.value as THREE.Vector3).copy(sunDir);
        const sunAbove = Math.max(0, Math.min(1, (atm.sunAltDeg + 6) / 14));
        const clearFactor = 1 - atm.cloudCover * 0.72;
        this.skyMat.uniforms.uSunGlowStrength!.value =
            sunAbove *
            clearFactor *
            (atm.phase === "dawn" || atm.phase === "dusk" || atm.phase === "golden" ? 0.85 : 0.42);

        const moonDir = altAzToDir(atm.moon.altDeg, atm.moon.azDeg, this.tmpMoonDir);
        (this.skyMat.uniforms.uMoonDir!.value as THREE.Vector3).copy(moonDir);
        const moonAbove = Math.max(0, Math.min(1, (atm.moon.altDeg + 2) / 10));
        this.skyMat.uniforms.uMoonGlowStrength!.value =
            (atm.isNight ? 0.34 : 0.04) * moonAbove * (0.25 + 0.75 * atm.moon.illumination) * clearFactor;

        // 3. Sun Disc + Corona
        const sunVisible = atm.sunAltDeg > -3.5 && clearFactor > 0.15;
        this.sunSprite.visible = sunVisible;
        if (sunVisible) {
            this.sunSprite.position.copy(sunDir).multiplyScalar(SUN_DIST);
            const lowSun = 1 - Math.max(0, Math.min(1, atm.sunAltDeg / 22));
            const sunScale = 28 + lowSun * 14;
            this.sunSprite.scale.set(sunScale, sunScale, 1);
            this.sunMat.color.set(lowSun > 0.45 ? "#ffbe7a" : "#fff7e6");
            this.sunMat.opacity = Math.max(0.15, sunAbove * (1 - atm.cloudCover * 0.8));
        }

        // 4. Accurate Moon with Real Lunar Phase Terminator
        const moonVisible = atm.moon.altDeg > -2.5;
        this.moonMesh.visible = moonVisible;
        this.moonHaloSprite.visible = moonVisible && atm.moon.illumination > 0.06;
        if (moonVisible) {
            this.moonMesh.position.copy(moonDir).multiplyScalar(MOON_DIST);
            this.moonHaloSprite.position.copy(moonDir).multiplyScalar(MOON_DIST + 1.5);
            this.moonMat.uniforms.uPhase!.value = atm.moon.phase;
            this.moonMat.uniforms.uHemiFlip!.value = atm.latitudeDeg >= 0 ? 1.0 : -1.0;
            // Subtle earthshine at night; faint pale lunar crescent during clear daytime
            const nightWeight = Math.max(0, Math.min(1, (6 - atm.sunAltDeg) / 16));
            this.moonMat.uniforms.uEarthshine!.value = 0.015 + nightWeight * 0.085;
            const cloudFade = 1 - atm.cloudCover * 0.78;
            const daytimeAtten = 0.35 + 0.65 * nightWeight;
            this.moonMat.uniforms.uOpacity!.value = Math.max(0.08, moonAbove * cloudFade * daytimeAtten);
            this.moonHaloMat.opacity =
                nightWeight * moonAbove * cloudFade * (0.14 + 0.56 * atm.moon.illumination);
            const haloScale = 24 + atm.moon.illumination * 18;
            this.moonHaloSprite.scale.set(haloScale, haloScale, 1);
        }

        // 5. Stars + Constellations
        this.starsMat.uniforms.uVisibility!.value = atm.starVisibility;
        this.constellationMat.opacity = atm.starVisibility * 0.16;

        // 6. Clouds density & sunlit/sunset/moonlit tint
        const cloudTint = cloudTintForPhase(atm.phase, atm.weather);
        const visibleRatio = Math.max(0.22, Math.min(1, atm.cloudCover * 1.08));
        const weatherOpacityScale =
            atm.weather === "clear"
                ? 0.42
                : atm.weather === "partly_cloudy"
                  ? 0.72
                  : atm.weather === "storm"
                    ? 0.92
                    : 0.86;
        for (const slot of this.cloudSlots) {
            const active = slot.threshold <= visibleRatio;
            slot.sprite.visible = active;
            if (active) {
                slot.material.color.set(cloudTint);
                slot.material.opacity = slot.baseOpacity * weatherOpacityScale;
            }
        }
    }

    public updateFrame(camera: THREE.Camera, nowMs: number): void {
        if (!this.group.visible) return;
        // Billboard the phase-shaded Moon quad cleanly toward the active camera
        if (this.moonMesh.visible) {
            this.moonMesh.lookAt(camera.position);
        }
        // Subtle star twinkle uniform
        this.starsMat.uniforms.uTime!.value = nowMs * 0.001;

        // Gentle realistic cloud drift
        if (this.lastDriftMs > 0) {
            const dt = Math.min(0.25, Math.max(0, (nowMs - this.lastDriftMs) * 0.001));
            for (const slot of this.cloudSlots) {
                if (!slot.sprite.visible) continue;
                slot.angle += slot.driftSpeed * dt;
                slot.sprite.position.x = Math.cos(slot.angle) * slot.radius;
                slot.sprite.position.z = Math.sin(slot.angle) * slot.radius;
            }
        }
        this.lastDriftMs = nowMs;
    }

    public dispose(): void {
        for (const tex of this.ownedTextures) {
            tex.dispose();
        }
        this.group.traverse((obj) => {
            if (
                obj instanceof THREE.Mesh ||
                obj instanceof THREE.Points ||
                obj instanceof THREE.LineSegments ||
                obj instanceof THREE.Sprite
            ) {
                obj.geometry?.dispose();
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                for (const m of mats) m?.dispose();
            }
        });
    }
}

function skyGradientForPhase(
    phase: TwinSkyPhase,
    weather: TwinWeatherKind,
): { zenith: string; horizon: string; ground: string; sunGlow: string } {
    const overcast = weather === "overcast" || weather === "rain" || weather === "storm" || weather === "fog";
    if (phase === "night") {
        if (weather === "storm" || weather === "rain") {
            return { zenith: "#050911", horizon: "#111a28", ground: "#090d14", sunGlow: "#2c3d59" };
        }
        if (overcast) {
            return { zenith: "#0d1524", horizon: "#1c273b", ground: "#101621", sunGlow: "#364663" };
        }
        return { zenith: "#040814", horizon: "#12213d", ground: "#090f1c", sunGlow: "#45639c" };
    }
    if (phase === "dawn") {
        return overcast
            ? { zenith: "#293245", horizon: "#5d5a6b", ground: "#242834", sunGlow: "#d99b82" }
            : { zenith: "#17254a", horizon: "#d47c6a", ground: "#252130", sunGlow: "#ffb074" };
    }
    if (phase === "dusk") {
        return overcast
            ? { zenith: "#242c3d", horizon: "#524c5c", ground: "#1f222c", sunGlow: "#c9856d" }
            : { zenith: "#121d40", horizon: "#c7685c", ground: "#1d1b29", sunGlow: "#ff9359" };
    }
    if (phase === "golden") {
        return overcast
            ? { zenith: "#465569", horizon: "#8c8988", ground: "#353c47", sunGlow: "#f0c89c" }
            : { zenith: "#29528a", horizon: "#e09f6d", ground: "#373c46", sunGlow: "#ffc47d" };
    }
    // Daytime
    if (weather === "storm") {
        return { zenith: "#252f3d", horizon: "#495666", ground: "#252c36", sunGlow: "#8a98a8" };
    }
    if (weather === "rain") {
        return { zenith: "#384659", horizon: "#697787", ground: "#333d4a", sunGlow: "#b4c2d1" };
    }
    if (weather === "overcast" || weather === "fog") {
        return { zenith: "#56677a", horizon: "#93a1b0", ground: "#46505c", sunGlow: "#dce4ed" };
    }
    if (weather === "snow") {
        return { zenith: "#6d8299", horizon: "#b9c8d6", ground: "#5c6875", sunGlow: "#eef4fa" };
    }
    return { zenith: "#235da6", horizon: "#9bc4eb", ground: "#3b4c5e", sunGlow: "#fff0cf" };
}

function cloudTintForPhase(phase: TwinSkyPhase, weather: TwinWeatherKind): string {
    if (weather === "storm") return phase === "night" ? "#1e2736" : "#4f5b6b";
    if (weather === "rain") return phase === "night" ? "#273245" : "#7e8b9c";
    if (phase === "night") return "#3b4e73";
    if (phase === "dawn") return "#e6a494";
    if (phase === "dusk") return "#db8d7d";
    if (phase === "golden") return "#ffdbb5";
    if (weather === "overcast") return "#c7d1dc";
    return "#f5f8fc";
}
