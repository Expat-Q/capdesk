import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        obsidian: "#0B0E11",
        panel: "#13171D",
        panelAlt: "#1A2029",
        borderSubtle: "#242C38",
        ink: "#F1F5F9",
        inkMuted: "#94A3B8",
        emeraldAccent: "#10B981",
        emeraldBg: "#06281E",
        amberWarn: "#F59E0B",
        amberBg: "#2A1E08",
        dangerRed: "#EF4444",
        dangerBg: "#2D1114",
        skyAccent: "#38BDF8",
      },
      fontFamily: {
        sans: ["var(--font-space-grotesk)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains-mono)", "monospace"],
      },
      borderRadius: {
        control: "4px",
        panel: "6px",
      },
    },
  },
  plugins: [],
};

export default config;
