export function FishFlowLogo({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect x="16" y="16" width="480" height="480" rx="112" fill="#0284c7" />
      <path
        d="M 166 256 L 62 172 C 50 162 42 170 48 186 L 76 256 L 48 326 C 42 342 50 350 62 340 Z"
        fill="#ffffff"
        stroke="#ffffff"
        strokeWidth="12"
        strokeLinejoin="round"
      />
      <path
        d="M 132 256 C 132 158 230 120 314 130 C 392 140 438 196 446 256 C 438 316 392 372 314 382 C 230 392 132 354 132 256 Z"
        fill="#ffffff"
      />
      <path
        d="M 212 192 H 328 A 12 12 0 0 1 340 204 V 218 A 12 12 0 0 1 328 230 H 256 V 250 H 306 A 12 12 0 0 1 318 262 V 276 A 12 12 0 0 1 306 288 H 256 V 316 A 12 12 0 0 1 244 328 H 224 A 12 12 0 0 1 212 316 V 204 A 12 12 0 0 1 212 192 Z"
        fill="#0284c7"
      />
      <circle cx="386" cy="216" r="13" fill="#0284c7" />
    </svg>
  );
}
