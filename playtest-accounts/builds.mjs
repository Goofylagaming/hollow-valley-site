// Hands approved testers the playtest build files. The files stay in a
// private GitHub release; this server keeps the read-only key and gives out
// GitHub's own short-lived download links, so no game data passes through here.
import { PlaytestError } from './service.mjs';

const API = 'https://api.github.com';
const NAME_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/;
const LIST_SECONDS = 60;

export class BuildSource {
  constructor({ token, repo, tag, fetchImpl = fetch, now = () => Date.now() }) {
    if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !tag) throw new Error('Build downloads need a GitHub token, owner/repo and release tag.');
    this.token = token; this.repo = repo; this.tag = tag; this.fetch = fetchImpl; this.now = now;
    this.cache = null;
  }

  headers(accept) {
    return {
      Authorization: `Bearer ${this.token}`, Accept: accept,
      'User-Agent': 'primalbound-playtest-accounts', 'X-GitHub-Api-Version': '2022-11-28'
    };
  }

  async json(pathname) {
    const response = await this.fetch(`${API}${pathname}`, { headers: this.headers('application/vnd.github+json'), signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for the build list`);
    return response.json();
  }

  // name -> { id, size } for every file of the release. Cached for a minute.
  async assets() {
    if (this.cache && this.now() - this.cache.at < LIST_SECONDS * 1000) return this.cache.assets;
    const release = await this.json(`/repos/${this.repo}/releases/tags/${encodeURIComponent(this.tag)}`);
    const assets = new Map();
    for (let page = 1; page <= 50; page += 1) {
      const batch = await this.json(`/repos/${this.repo}/releases/${release.id}/assets?per_page=100&page=${page}`);
      for (const asset of batch) if (NAME_PATTERN.test(asset.name)) assets.set(asset.name, { id: asset.id, size: asset.size });
      if (batch.length < 100) break;
    }
    this.cache = { at: this.now(), assets };
    return assets;
  }

  async list() {
    return [...(await this.assets())].map(([name, { size }]) => ({ name, size }));
  }

  // A download link for one file. GitHub signs it and it stops working after a few minutes.
  async link(name) {
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw new PlaytestError(400, 'bad_file', 'Unknown file.');
    let asset = (await this.assets()).get(name);
    if (!asset) { this.cache = null; asset = (await this.assets()).get(name); }
    if (!asset) throw new PlaytestError(404, 'bad_file', 'That file is not part of the playtest build.');
    const response = await this.fetch(`${API}/repos/${this.repo}/releases/assets/${asset.id}`, {
      headers: this.headers('application/octet-stream'), redirect: 'manual', signal: AbortSignal.timeout(15_000)
    });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location || !location.startsWith('https://')) {
      throw new Error(`GitHub answered ${response.status} for a build file`);
    }
    return location;
  }
}
