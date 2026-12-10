// The The cable-box look feature page (#/features/look).
import { FEATURES, SHOTS, featureHref } from '../../site.js';
import { FeatureLayout, Shot } from '../../components/Layout.jsx';

const PAGE = FEATURES.find((page) => page.slug === 'look');

/**
 * Renders the The cable-box look page.
 * @returns {JSX.Element} The page.
 */
export default function LookPage() {
  return (
    <FeatureLayout page={PAGE}>
      <section>
        <Shot src={SHOTS.guideHd} alt="The program guide in the HD cable-box skin: black, square cells with a blue focus bar" caption="The HD skin, which new installs start on." />
        <h2>One cable-box layout, three skins</h2>
        <p>The whole box uses one layout, modelled on digital cable boxes from the mid-2000s to the mid-2010s, in three skins. <strong>Classic '05</strong> is navy blue and rounded with a pale-yellow focus, and its guide has a feature strip under the listings. <strong>HD '15</strong> is black and square with a blue focus bar. <strong>Cloud Guide '16</strong> is dark navy, with tabs along the top, the time in the guide's corner, posters beside the listings and On Demand shelves, and rounded cells.</p>
        <ul>
          <li>The guide keeps live TV playing in its corner.</li>
          <li>A channel banner and mini guide sit over the picture.</li>
          <li><span className="menu-path">Menu</span> opens a quick menu, then the main menu.</li>
          <li><kbd>I</kbd> opens a full program page with its actions as icons.</li>
          <li>Pages of its own: search with an on-screen keyboard, listings by channel, and messages for reminders and downloaded updates.</li>
          <li>The setup screen changes to match, showing the setting you're on and what it does at the top.</li>
        </ul>
        <p>In a desktop window the layout uses smaller type, so the guide fits about twice as many channels. In <a href={featureHref('tv-mode')}>TV mode</a> it keeps type you can read from across the room.</p>
      </section>

      <section>
        <h2>Each skin, its own era</h2>
        <p>A skin sets the screen shape (4:3 for Classic, 16:9 for HD and Cloud), the fonts and colours, and how every control looks, from the guide to setup's switches. Pick one from three cards on <span className="menu-path">Setup › Look › Theme</span>, and give the guide and menus their own size at a desk and in TV mode on <span className="menu-path">Look › Sizes</span>.</p>
        <p>The look stays the same while you surf. A channel's <span className="menu-path">Identity</span> sets its own accent colour, which tints its number, logo plate and station ID, along with its tune sound and static style. Anything left on <span className="menu-path">Inherit</span> follows the box.</p>
      </section>

      <section>
        <h2>The CRT picture</h2>
        <p>Sliders for scanlines, vignette, grain, flicker, curvature and burn-in recreate an old tube, with a live preview as you drag. <kbd>C</kbd> switches the effect off and on.</p>
        <ul>
          <li><kbd>V</kbd> cycles picture-color presets: standard, vivid and cinema.</li>
          <li><kbd>A</kbd> cycles how the picture fits: <strong>standard</strong> letterboxing, <strong>stretch</strong> (deliberately distorted, like a widescreen picture squeezed onto an old set) and <strong>fill</strong>, which zooms to fill the screen.</li>
          <li><strong>Auto display mode</strong> imitates an era-appropriate resolution and shape per file or per theme.</li>
          <li>Power off and on with a CRT collapse and warm-up.</li>
        </ul>
      </section>

      <section>
        <h2>The logo bug</h2>
        <p>A channel can show its logo in a corner, like a network watermark. Leave it in one spot long enough and it develops a faint burn-in ghost, the way a real tube did. That's on purpose.</p>
        <p>Press <kbd>O</kbd> for the live layout editor: drag and anchor the logo and on-screen cards over the running channel, resize them with handles, and snap to a grid if you like. A panel on the side of the screen lists every element by group (channel branding, program cards, pop-ups, the ticker), marks the ones you've placed, and says whether a placement is for this channel only or every channel. Picture shape, snap and guides are under <span className="menu-path">More</span>; <kbd>?</kbd> lists the keys.</p>
      </section>

      <section>
        <h2>Comfort and photosensitivity</h2>
        <div className="callout caution">
          <p><b>Some effects flicker or flash:</b> the flicker slider, the static burst when you change channel, the power animations, and the optional signal-glitch, breaking-news and emergency-alert overlays. Set flicker to 0, turn channel static off, press <kbd>C</kbd> to drop the CRT effect, and switch off the glitch and alert plug-ins if you're sensitive to flashing. First-run setup offers this as a choice between Full retro look, Gentle and Minimal. The pictures themselves come from your own media, which RerunTV can't change.</p>
        </div>
      </section>

      <section className="where">
        <h2>Where to find it</h2>
        <ul>
          <li>Themes: <span className="menu-path">Setup › Look › Theme</span>.</li>
          <li>The logo bug, program cards and sizes: their pages under <span className="menu-path">Setup › Look</span>.</li>
          <li>CRT sliders, picture and aspect: <span className="menu-path">Setup › Picture &amp; sound › Picture</span>.</li>
          <li>Logo and identity: a channel's <span className="menu-path">Look</span> page.</li>
        </ul>
      </section>
    </FeatureLayout>
  );
}
