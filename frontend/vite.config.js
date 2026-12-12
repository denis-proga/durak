import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /[\\/]three[\\/]build[\\/]three\.core\.js$/, priority: 2 },
            { name: 'three-renderer', test: /[\\/]three[\\/]build[\\/]three\.module\.js$/, priority: 1 },
          ],
        },
      },
    },
  },
})
