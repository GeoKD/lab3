/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // existing app-specific tokens
        'my-black': '#0B0E13',
        'my-gray': '#2e3237ff',
        'my-accent': 'rgb(59 140 246 / 0.5)',

        // semantic palette for centralized theming
        primary: {
          DEFAULT: '#60a5fa',
          600: '#0051ffff',
          700: '#1d4ed8'
        },
        secondary: {
          DEFAULT: '#a78bfa',
          600: '#7c3aed'
        },
        accent: {
          DEFAULT: '#657b94ff',
          600: '#eb1313ff'
        },
        success: '#22c55e',
        danger: '#ef4444',
        tabs: '#20262cff',
        borders: 'hsl(220 15% 20%)',
        panel: 'hsl(220 23% 9%)',
        muted: '#FFFFFF',
        tabsgroup: 'hsla(216, 16%, 18%, 1.00)',
      },
      borderRadius: {
        '4xl': '2rem'
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui']
      }
    },
  },
  plugins: [],
}
