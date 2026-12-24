import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const startSW = () => {
    window.setTimeout(() => {
      registerSW({ immediate: false });
    }, 2000);
  };
  if (document.readyState === 'complete') {
    startSW();
  } else {
    window.addEventListener('load', startSW, { once: true });
  }
}

createRoot(document.getElementById('root')!).render(<App />);
(window as Window & { __CINENAS_MOUNTED__?: boolean }).__CINENAS_MOUNTED__ = true;
