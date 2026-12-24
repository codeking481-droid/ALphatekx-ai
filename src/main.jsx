import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import '@/index.css'
import { reloadOnceForChunk } from '@/lib/resilience'

// Vite fires this when a lazy chunk from an older deploy is gone.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadOnceForChunk(event?.payload || new Error('Loading chunk failed'))) event.preventDefault();
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <App />
)
