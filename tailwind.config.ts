import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class", ".never-dark-mode"],
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "var(--font-sans)",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "BlinkMacSystemFont",
          '"Segoe UI"',
          "Roboto",
          "sans-serif",
        ],
      },
      colors: {
        black: "#000000",
        white: "#FFFFFF",
        magenta: {
          DEFAULT: "#FF1493",
          hover: "#E01283",
        },
        lime: {
          DEFAULT: "#B7FF00",
          hover: "#A3E600",
          light: "#F7FFE5",
        },
        grey: {
          900: "#1A1A1A",
          700: "#4D4D4D",
          500: "#808080",
          300: "#B3B3B3",
          100: "#E6E6E6",
        },
        canvas: "var(--canvas-bg)",
        shell: "var(--shell-bg)",
        card: {
          DEFAULT: "var(--card-bg)",
          subtle: "var(--card-subtle)",
          dashed: "var(--card-dashed)",
        },
        brand: {
          lime: "var(--brand-lime)",
          magenta: "var(--brand-magenta)",
          black: "var(--brand-black)",
          purple: "var(--brand-purple)",
          "purple-hover": "var(--brand-purple-hover)",
          "purple-light": "var(--brand-purple-light)",
          navy: "var(--brand-navy)",
          "navy-hover": "var(--brand-navy-hover)",
        },
        text: {
          primary: "var(--text-primary)",
          secondary: "var(--text-secondary)",
          tertiary: "var(--text-tertiary)",
          muted: "var(--text-muted)",
          "on-purple": "var(--text-on-purple)",
          "on-navy": "var(--text-on-navy)",
          "on-lime": "var(--text-on-lime)",
        },
        border: {
          light: "var(--border-light)",
          focus: "var(--border-focus)",
        },
        destructive: {
          DEFAULT: "var(--destructive)",
          foreground: "var(--destructive-foreground)",
        },
        status: {
          success: {
            DEFAULT: "rgb(var(--status-success-rgb) / <alpha-value>)",
            bg: "var(--status-success-bg)",
            text: "var(--status-success-text)",
            dot: "var(--status-success-dot)",
          },
          warning: {
            DEFAULT: "rgb(var(--status-warning-rgb) / <alpha-value>)",
            bg: "var(--status-warning-bg)",
            text: "var(--status-warning-text)",
            dot: "var(--status-warning-dot)",
          },
          danger: {
            DEFAULT: "rgb(var(--status-danger-rgb) / <alpha-value>)",
            bg: "var(--status-danger-bg)",
            text: "var(--status-danger-text)",
            dot: "var(--status-danger-dot)",
          },
          info: {
            bg: "var(--status-info-bg)",
            text: "var(--status-info-text)",
            dot: "var(--status-info-dot)",
          },
        },
      },
      borderRadius: {
        sm: "var(--radius-sm)",
        md: "var(--radius-md)",
        lg: "var(--radius-lg)",
        shell: "var(--radius-shell)",
      },
      boxShadow: {
        shell: "var(--shadow-shell)",
        card: "var(--shadow-card)",
        float: "var(--shadow-float)",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;

