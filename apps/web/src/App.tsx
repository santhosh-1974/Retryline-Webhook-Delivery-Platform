export const APP_NAME = import.meta.env.VITE_APP_NAME?.trim() || 'Retryline';

export function App() {
  return (
    <main className="page-container">
      <h1>{APP_NAME}</h1>
      <p>Webhooks that retry when your customer&apos;s server is down.</p>
    </main>
  );
}
