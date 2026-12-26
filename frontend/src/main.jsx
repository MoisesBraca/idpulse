import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './custom.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary label="o aplicativo">
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
