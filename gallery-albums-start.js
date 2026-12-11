// Starts gallery-albums.js on a public page: the albums photographers added are read from the
// club's database, with the address and the key every visitor of the members app uses.
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './app/config.js';

// The database is asked from the club's site, and from a copy of it served at "localhost" (a
// developer's own preview, the end-to-end tests). A copy opened anywhere else shows what is
// written into its pages: the test pages of this repository are served at 127.0.0.1 and ask nothing.
const HOSTS = ['calbluefc.com', 'www.calbluefc.com', 'localhost'];

if (window.CalBlueAlbums && HOSTS.includes(window.location.hostname)) {
  window.CalBlueAlbums.start({ url: SUPABASE_URL, key: SUPABASE_ANON_KEY }).catch(() => {
    // A page that cannot be drawn from the database stays as it is written.
  });
}
