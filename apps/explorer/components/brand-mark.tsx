export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 512 512"
      aria-hidden
      className={className}
      focusable="false"
    >
      <g transform="translate(0 512) scale(1 -1)">
        <path
          fill="currentColor"
          d="M297 -162Q234 -162 186.5 -143Q139 -124 108 -89Q77 -54 66 -8L190 0Q199 -29 224 -45.5Q249 -62 297 -62Q359 -62 391.5 -35Q424 -8 424 44L424 114Q405 75 366.5 51.5Q328 28 273 28Q208 28 157 60.5Q106 93 77 151Q48 209 48 284Q48 363 76.5 421.5Q105 480 155 513Q205 546 270 546Q325 546 365.5 521Q406 496 426 452L428 534L542 534L542 55Q542 -16 512 -64.5Q482 -113 427 -137.5Q372 -162 297 -162ZM297 127Q353 127 388 168Q423 209 424 286Q424 337 408.5 373Q393 409 364 427.5Q335 446 297 446Q237 446 204 404.5Q171 363 171 286Q171 209 204.5 168Q238 127 297 127Z"
          transform="translate(34.823672 182.237288) scale(0.384181)"
        />
        <path
          fill="currentColor"
          d="M70 24L70 136L467 308L467 274L70 446L70 557L530 358L530 223Z"
          transform="translate(247.097444 169.580225) scale(0.399317)"
        />
        <path
          fill="var(--brand-blue)"
          d="M72 -107L72 0L528 0L528 -107Z"
          transform="translate(246.046609 163.101756) scale(0.40282)"
        />
      </g>
    </svg>
  );
}
