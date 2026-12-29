import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = `http://127.0.0.1:${process.env.PORT ?? 8787}`;
export default defineConfig({ plugins: [react(), tailwindcss()], build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'charts', test: /node_modules[\\/](recharts|d3-|victory|lightweight-charts|fancy-canvas|@reduxjs|immer|reselect)/ }, { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|motion|framer-motion|motion-dom)[\\/]/ }] } } } }, server: { port: 5173, proxy: { '/api': { target: api, ws: true } } } });
