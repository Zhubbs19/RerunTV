// The On Demand and DVR feature page (#/features/on-demand).
import { FEATURES, featureHref } from '../../site.js';
import { FeatureLayout } from '../../components/Layout.jsx';

const PAGE = FEATURES.find((page) => page.slug === 'on-demand');

/**
 * Renders the On Demand and DVR page.
 * @returns {JSX.Element} The page.
 */
export default function OnDemandPage() {
  return (
    <FeatureLayout page={PAGE}>
      <section>
        <h2>Rent it, watch it whenever</h2>
        <p>On Demand works the way a cable box's did, over your own <a href={featureHref('library')}>media library</a>. Browse New Releases, Movies and TV Shows by category, Premium Channels, Kids, Categories and A-Z. Order a title and it starts at once; it stays in <span className="menu-path">My Rentals</span> until its rental runs out, so you can stop and come back with Resume or Restart.</p>
        <div className="callout">
          <p><b>Prices are pretend.</b> Titles show a price and ask you to order them because that's how the boxes looked. Nothing is ever charged, and you can make everything free.</p>
        </div>
      </section>

      <section>
        <h2>What's on the shelves</h2>
        <ul>
          <li><strong>Movies</strong> open on All Movies, then genres and the collection folders your movies sit in.</li>
          <li><strong>TV Shows</strong> open on All Shows, genres, and Cartoons &amp; Shorts; a show lists its episodes, and its episodes can be ordered together as a package.</li>
          <li><strong>Premium Channels</strong> give each of your channels an On Demand folder of the titles it airs, included with the channel.</li>
          <li><strong>Watch a Preview</strong> plays part of a title you haven't rented, with Order Now.</li>
        </ul>
      </section>

      <section>
        <h2>Watching</h2>
        <p>A rental plays on the On Demand channel (CH 1000). OK or Space pauses, ◀ ▶ skip back 10 seconds or ahead 30, and Back stops and returns to the title, with the box's progress bar along the bottom. Profiles keep their own rentals, and a profile's rating limits apply here too.</p>
      </section>

      <section>
        <h2>The DVR screens</h2>
        <p>My Recordings lists what the DVR has recorded, with how full it is and sorting by date or title; Future Recordings lists what is set to record; Set a Recording picks a channel and a program. Recordings play with the same controls. Recording itself needs the Tape Deck plug-in.</p>
      </section>

      <section className="where">
        <h2>Where to find it</h2>
        <ul>
          <li>The Main Menu, the Quick Menu, the TV menu, or CH 1000.</li>
          <li>On the HD skin, the channel banner's <span className="menu-path">On Demand</span> button when the show on now is in your library.</li>
          <li>Settings: <span className="menu-path">Setup › Guide &amp; Time Machine › Guide › On Demand</span>.</li>
        </ul>
      </section>
    </FeatureLayout>
  );
}
