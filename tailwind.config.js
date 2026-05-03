/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx,ts,tsx}"],
  theme: {
    extend: {
      colors: {
        "app-shell": "#020817",
        panel: "#061225",
        rail: "#020b1a",
        center: "#040f22"
      },
      boxShadow: {
        glow: "0 0 24px rgba(56, 189, 248, 0.2)"
      }
    }
  },
  plugins: []
};
