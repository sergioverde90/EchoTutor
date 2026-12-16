import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './styles.css';

// Intentionally no <StrictMode>: its double-invoked effects in dev would
// create two chat sessions per visit.
createRoot(document.getElementById('root')!).render(<App />);
