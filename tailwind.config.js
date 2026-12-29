/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        surface: {
          950: '#070b14',
          900: '#0c1220',
          800: '#131c31',
          700: '#1c2944',
        },
        accent: {
          cyan: '#22d3ee',
          blue: '#3b82f6',
          indigo: '#6366f1',
        },
      },
      fontFamily: {
        sans: [
          'Segoe UI Variable',
          'Microsoft YaHei UI',
          'Microsoft YaHei',
          'PingFang SC',
          'system-ui',
          'sans-serif',
        ],
      },
    },
  },
  plugins: [],
};
