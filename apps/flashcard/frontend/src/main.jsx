import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@shared/ui.css'
import './cards.css'
import './study.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
