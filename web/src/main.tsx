import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { shouldBoot } from './Boot.tsx';
import { useLab } from './store.ts';
import './app.css';

if (shouldBoot()) useLab.setState({ booting: true });
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
