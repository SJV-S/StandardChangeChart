// Build-time config for the Tailwind CLI (scripts/build/Tailwind/build.sh).
// Not used at runtime — the browser only sees the built CSS file.
// Content paths are relative to the project root (build.sh cd's there before invoking the CLI).
module.exports = {
  content: [
    './templates/**/*.html',
    './static/SCC/**/*.js',
    './static/Server/**/*.js',
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#0891b2',
          hover: '#0e7490',
          light: '#ecfeff',
        },
      },
    },
  },
  plugins: [],
}
