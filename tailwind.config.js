/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./*.html", "./berkshire/**/*.html", "./blog/*.html", "./vondr/*.html", "./sentinel/*.html", "./horizn/*.html"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        "primary": "#0071e3",
        "on-primary": "#ffffff",
        "primary-container": "#e8f1fc",
        "on-primary-container": "#0b3d7a",
        "primary-fixed": "#e8f1fc",
        "primary-fixed-dim": "#cfe3fa",
        "on-primary-fixed": "#0b3d7a",
        "on-primary-fixed-variant": "#0058b0",
        "secondary": "#0066cc",
        "on-secondary": "#ffffff",
        "secondary-container": "#e8f1fc",
        "on-secondary-container": "#0b3d7a",
        "secondary-fixed": "#e8f1fc",
        "secondary-fixed-dim": "#cfe3fa",
        "on-secondary-fixed": "#0b3d7a",
        "on-secondary-fixed-variant": "#0058b0",
        "tertiary": "#0071e3",
        "on-tertiary": "#ffffff",
        "tertiary-container": "#e8f1fc",
        "on-tertiary-container": "#0b3d7a",
        "tertiary-fixed": "#e8f1fc",
        "tertiary-fixed-dim": "#cfe3fa",
        "on-tertiary-fixed": "#0b3d7a",
        "on-tertiary-fixed-variant": "#0058b0",
        "background": "#ffffff",
        "on-background": "#1d1d1f",
        "surface": "#ffffff",
        "on-surface": "#1d1d1f",
        "surface-variant": "#f5f5f7",
        "on-surface-variant": "#6e6e73",
        "surface-container-lowest": "#ffffff",
        "surface-container-low": "#fbfbfd",
        "surface-container": "#f5f5f7",
        "surface-container-high": "#f5f5f7",
        "surface-container-highest": "#ececf0",
        "surface-dim": "#f5f5f7",
        "surface-bright": "#ffffff",
        "surface-tint": "#0071e3",
        "inverse-surface": "#1d1d1f",
        "inverse-on-surface": "#f5f5f7",
        "inverse-primary": "#2997ff",
        "outline": "#86868b",
        "outline-variant": "#d2d2d7",
        "error": "#d70015",
        "on-error": "#ffffff",
        "error-container": "#ffe5e7",
        "on-error-container": "#8a000d"
      },
      borderRadius: {
        DEFAULT: "0.25rem",
        lg: "0.5rem",
        xl: "0.75rem",
        full: "9999px"
      },
      spacing: {
        "gutter": "22px",
        "section-gap-mobile": "64px",
        "base": "8px",
        "container-max-width": "1120px",
        "section-gap-desktop": "120px"
      },
      fontFamily: {
        "headline-md": ["-apple-system", "BlinkMacSystemFont", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "sans-serif"],
        "headline-lg": ["-apple-system", "BlinkMacSystemFont", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "sans-serif"],
        "body-md": ["-apple-system", "BlinkMacSystemFont", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "sans-serif"],
        "label-md": ["-apple-system", "BlinkMacSystemFont", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "sans-serif"],
        "display-lg": ["-apple-system", "BlinkMacSystemFont", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "sans-serif"],
        "display-lg-mobile": ["-apple-system", "BlinkMacSystemFont", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "sans-serif"],
        "body-lg": ["-apple-system", "BlinkMacSystemFont", "SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "sans-serif"]
      },
      fontSize: {
        "headline-md": ["32px", { lineHeight: "1.3", fontWeight: "600" }],
        "headline-lg": ["48px", { lineHeight: "1.2", fontWeight: "600" }],
        "body-md": ["16px", { lineHeight: "1.6", fontWeight: "400" }],
        "label-md": ["14px", { lineHeight: "1.2", letterSpacing: "0.05em", fontWeight: "600" }],
        "display-lg": ["64px", { lineHeight: "1.1", letterSpacing: "-0.02em", fontWeight: "700" }],
        "display-lg-mobile": ["40px", { lineHeight: "1.2", fontWeight: "700" }],
        "body-lg": ["18px", { lineHeight: "1.6", fontWeight: "400" }]
      }
    }
  },
  plugins: [
    require("@tailwindcss/forms"),
    require("@tailwindcss/container-queries")
  ]
}
