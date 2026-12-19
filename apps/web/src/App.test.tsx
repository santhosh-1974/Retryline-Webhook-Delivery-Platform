import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { APP_NAME } from './config.js';

describe('Web routes and copy rules', () => {
  it('renders landing, docs, privacy, terms, auth, and 404 without banned em dashes', () => {
    expect(APP_NAME).toBe('Retryline');

    for (const path of ['/', '/docs', '/privacy', '/terms', '/signup', '/login', '/missing']) {
      const html = renderToStaticMarkup(<App initialEntries={[path]} />);
      expect(html).not.toContain('—');
      expect(html).not.toContain('Made with AI');
    }

    const landingHtml = renderToStaticMarkup(<App initialEntries={['/']} />);
    expect(landingHtml).toContain('Webhooks that retry when your customer&#x27;s server is down');
    expect(landingHtml).toContain('Example');
    expect(landingHtml).toContain('503');
    expect(landingHtml).toContain('200');
    expect(landingHtml).toContain('Create account');
    expect(landingHtml).toContain('Read the docs');

    const docsHtml = renderToStaticMarkup(<App initialEntries={['/docs']} />);
    expect(docsHtml).toContain('Signature verification (Node.js)');
    expect(docsHtml).toContain('timingSafeEqual');

    const privacyHtml = renderToStaticMarkup(<App initialEntries={['/privacy']} />);
    expect(privacyHtml).toContain('ap-south-1');
    expect(privacyHtml).toContain('retryline_session');

    const termsHtml = renderToStaticMarkup(<App initialEntries={['/terms']} />);
    expect(termsHtml).toContain('India');

    const notFoundHtml = renderToStaticMarkup(<App initialEntries={['/does-not-exist']} />);
    expect(notFoundHtml).toContain('Page not found');
  });
});
