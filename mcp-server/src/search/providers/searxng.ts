import fetch from 'node-fetch';
import { BaseSearchProvider } from './base.js';
import type { UnifiedSearchResult } from '../types.js';
import { ensureSearxngRunningAsync } from '../searxng-deploy.js';

/**
 * SearXNG — self-hosted, terminal fallback. Unlimited but requires an instance
 * to be deployed and SEARXNG_BASE_URL to be set; otherwise treated unavailable
 * rather than throwing (see isAvailable()).
 */
export class SearxngSearchProvider extends BaseSearchProvider {
  id = 'searxng';
  name = 'SearXNG';
  envVar = undefined;

  isAvailable(): boolean {
    const base = process.env.SEARXNG_BASE_URL || process.env.SEARXNG_URL;
    return !!base && base.trim().length > 0;
  }

  private async doFetch(url: string) {
    return fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json',
        'Connection': 'close',
      },
    });
  }

  async search(query: string, maxResults = 5): Promise<UnifiedSearchResult[]> {
    const base = (process.env.SEARXNG_BASE_URL || process.env.SEARXNG_URL || 'http://localhost:8080').replace(/\/$/, '');
    const url = `${base}/search?q=${encodeURIComponent(query)}&format=json`;

    let response;
    try {
      response = await this.doFetch(url);
    } catch (err) {
      const started = await ensureSearxngRunningAsync(base);
      if (!started) {
        throw err;
      }
      response = await this.doFetch(url);
    }

    if (!response.ok) {
      const error: any = new Error(`SearXNG HTTP ${response.status}: ${await response.text()}`);
      error.status = response.status;
      throw error;
    }

    const json = await response.json() as {
      results?: Array<{ title: string; url: string; content: string; engine: string }>;
    };
    this.recordSuccess();
    return (json.results || []).slice(0, maxResults).map(r => ({
      provider: 'searxng' as const,
      title: r.title,
      url: r.url,
      snippet: r.content,
    }));
  }
}
