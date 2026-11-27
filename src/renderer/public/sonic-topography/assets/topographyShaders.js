export const rippleSlots = 6

export const topographyVertex = `
  uniform float uTime;
  uniform float uIdleWave;
  uniform float uAudioIntensity;
  uniform float uResponseRange;
  uniform float uHalfExtent;
  uniform vec4 uSpectrum[32];

  struct Ripple {
    vec2 pos;
    float time;
    float strength;
    float isActive;
    float rippleType;
  };
  uniform Ripple uRipples[${rippleSlots}];

  varying vec2 vUv;
  varying vec3 vNormal;
  varying float vDistance;
  varying float vBandPosition;
  varying float vBandLevel;
  varying float vRelativeY;
  varying vec2 vRippleLight;

  float readBand(int index) {
    return uSpectrum[index / 4][index % 4];
  }

  void main() {
    vUv = uv;
    vNormal = normal;
    vRelativeY = position.y + 0.5;
    vec2 column = instanceMatrix[3].xz;
    vDistance = length(column);
    float radius = vDistance / max(1.0, uHalfExtent * uResponseRange);
    float falloff = 1.0 - smoothstep(0.69, 1.04, radius);

    // Lower frequency bands occupy the center, with higher bands near the rim.
    float bandOffset = sin(column.x * 0.12) * sin(column.y * 0.11) * min(radius * 10.0, 1.0) * 3.0;
    float band = clamp(radius * 147.0 + bandOffset, 0.0, 127.0);
    int lowerBand = int(floor(band));
    float signal = mix(readBand(lowerBand), readBand(min(lowerBand + 1, 127)), fract(band));
    float shape = 0.88 + 0.12 * cos(column.x * 0.49 + column.y * 0.37);
    vBandLevel = signal * falloff;
    vBandPosition = band / 127.0;
    float audioHeight = pow(vBandLevel, 0.96) * shape * uAudioIntensity * 15.0;
    float idleHeight = uIdleWave * falloff * (0.5 + 0.5 * cos(radius * 16.0 - uTime * 0.8)) * 0.25;
    vec3 lifted = position;
    lifted.y = -0.5 + vRelativeY * (0.38 + audioHeight + idleHeight);
    gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(lifted, 1.0);

    // Ripple age and distance affect the light alone.
    vRippleLight = vec2(0.0);
    for (int i = 0; i < ${rippleSlots}; i++) {
      float age = uTime - uRipples[i].time;
      if (uRipples[i].isActive < 0.5 || age < 0.0 || age >= 0.5) continue;
      float distanceFromOrigin = length(column - uRipples[i].pos);
      float offset = (distanceFromOrigin - age * 26.0) / 1.6;
      float fade = 1.0 - smoothstep(0.04, 0.5, age);
      float strength = min(uRipples[i].strength, 1.0);
      float light = exp(-offset * offset) * strength * fade * falloff;
      if (uRipples[i].rippleType < 0.5) {
        vRippleLight.x = max(vRippleLight.x, light);
      } else {
        vRippleLight.y = max(vRippleLight.y, light);
      }
    }
  }
`

export const topographyFragment = `
  uniform vec3 uBaseColor1;
  uniform vec3 uBaseColor2;
  uniform vec3 uCoolCore;
  uniform vec3 uCoolEdge;
  uniform vec3 uWarmCore;
  uniform vec3 uWarmEdge;
  uniform vec3 uRippleColor;
  uniform vec3 uPeakColor;
  uniform float uGlowIntensity;
  uniform float uPeakEnabled;
  uniform float uPeakIntensity;

  varying vec2 vUv;
  varying vec3 vNormal;
  varying float vDistance;
  varying float vBandPosition;
  varying float vBandLevel;
  varying float vRelativeY;
  varying vec2 vRippleLight;

  void main() {
    float illumination = smoothstep(0.015, 0.58, vBandLevel);
    float distanceFade = 1.0 - smoothstep(50.0, 84.0, vDistance);
    float peak = smoothstep(0.55, 0.9, vBandLevel) * uPeakEnabled * uPeakIntensity;
    vec3 core = mix(uWarmCore, uCoolCore, vBandPosition);
    vec3 rimColor = mix(uWarmEdge, uCoolEdge, vBandPosition);
    vec3 accent = mix(mix(core, rimColor, 0.42), uPeakColor, clamp(peak, 0.0, 1.0));
    vec3 floorColor = mix(uBaseColor1, uBaseColor2, 0.13);
    vec3 ripple = uRippleColor * vRippleLight.x + vec3(0.85) * vRippleLight.y;
    float glow = illumination * uGlowIntensity;
    float horizontalEdge = min(vUv.x, 1.0 - vUv.x);
    vec3 finalColor;

    if (vNormal.y > 0.5) {
      float edge = min(horizontalEdge, min(vUv.y, 1.0 - vUv.y));
      float edgeAA = max(0.004, 0.7 * fwidth(edge));
      float rim = 1.0 - smoothstep(0.065 - edgeAA, 0.065 + edgeAA, edge);
      float softEdge = 1.0 - smoothstep(0.03, 0.28, edge);
      finalColor = mix(floorColor, core, illumination * 0.46);
      finalColor += accent * (rim * 0.44 + softEdge * 0.12) * glow;
      finalColor += ripple * (0.20 + rim * 0.34);
    } else {
      float fromCap = 1.0 - vRelativeY;
      float rimAA = max(0.004, 0.7 * fwidth(fromCap));
      float rim = 1.0 - smoothstep(0.045 - rimAA, 0.045 + rimAA, fromCap);
      float capGlow = 1.0 - smoothstep(0.0, 0.2, fromCap);
      float sideEdge = 1.0 - smoothstep(0.01, 0.17, horizontalEdge);
      float faceLight = mix(0.59, 0.91, abs(vNormal.x));
      float bodyLight = 0.08 + 0.21 * smoothstep(0.0, 0.82, vRelativeY);
      finalColor = mix(floorColor * 0.64, core, illumination * bodyLight) * faceLight;
      finalColor += accent * (rim * 0.39 + capGlow * (0.13 + sideEdge * 0.16)) * glow;
      finalColor += ripple * capGlow * 0.24;
    }

    gl_FragColor = vec4(mix(uBaseColor1, finalColor, distanceFade), 1.0);
    #include <colorspace_fragment>
  }
`
