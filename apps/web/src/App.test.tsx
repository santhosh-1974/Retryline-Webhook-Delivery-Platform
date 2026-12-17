import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { APP_NAME, App } from './App.js';

describe('App shell', () => {
  it('renders the configured application name', () => {
    const html = renderToStaticMarkup(<App />);
    expect(APP_NAME).toBe('Retryline');
    expect(html).toContain('<h1>Retryline</h1>');
  });
});
