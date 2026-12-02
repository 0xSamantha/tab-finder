import { resolveQuery, searchYouTube, parseVideoId } from '../src/server/pipeline/resolve';

async function main() {
  console.log('url parse:', parseVideoId('https://youtu.be/dQw4w9WgXcQ?t=10'));
  console.log('url parse:', parseVideoId('https://www.youtube.com/watch?v=4fndeDfaWCg&list=x'));
  console.log('text parse:', parseVideoId('seven nation army'));
  const results = await searchYouTube('seven nation army bass tab', { limit: 3 });
  console.log('search:', results.map((r) => `${r.id} ${r.durationSeconds}s ${r.channel} :: ${r.title}`));
  const resolved = await resolveQuery('bohemian rhapsody');
  console.log('resolved:', resolved.video.title, '|', resolved.video.channel);
}

main().catch((e) => { console.error('FAILED', e); process.exit(1); });
