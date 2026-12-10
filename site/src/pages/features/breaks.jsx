// The Commercial breaks feature page (#/features/breaks).
import { FEATURES, featureHref } from '../../site.js';
import { FeatureLayout } from '../../components/Layout.jsx';

const PAGE = FEATURES.find((page) => page.slug === 'breaks');

/**
 * Renders the Commercial breaks page.
 * @returns {JSX.Element} The page.
 */
export default function BreaksPage() {
  return (
    <FeatureLayout page={PAGE}>
      <section>
        <h2>The bumper and ad pool</h2>
        <p>Everything that plays between shows lives in one shared pool: commercials, station IDs, "up next" bumpers and trivia cards. Add a whole folder at once, or add entries one at a time. A station ID can be text only, with no video file at all. Each entry is tagged with the channels or blocks it belongs to, so every break pulls from the right ones.</p>
        <p>RerunTV ships no commercials. You bring your own, the same way you bring your own shows.</p>
      </section>

      <section>
        <h2>When breaks happen</h2>
        <ul>
          <li><strong>A box-wide default</strong> sets how often breaks happen on any channel that doesn't set its own. Drag on the timeline or type exact break points.</li>
          <li><strong>Per channel</strong>, a channel can use its own bumper folder, its own interval, or break only before and after each show.</li>
          <li><strong>Per block</strong>, a stretch of the day can use different ads, or exist only to carve out an ad-free hour without changing what airs.</li>
          <li><strong>Presets</strong> save a break pattern and apply it to anything with a matching tag, so every show tagged "sitcom" breaks the same way.</li>
          <li><strong>The flow builder</strong> is a timeline for the rare channel that needs an exact order of segments, bumpers, ad pods and IDs, with its own simulator.</li>
        </ul>
        <p>A break that would land too close to a show's start or end, within a minute by default, moves to between programs. Ads can be kept from repeating too often, and a box-wide volume for commercials and bumpers sits beside the one for shows (see <a href={featureHref('sound')}>Sound</a>).</p>
      </section>

      <section>
        <h2>Shows pause for their breaks</h2>
        <p>A show stops where its break starts and picks up exactly there when the break ends, the way a broadcast really did. Rewind with the time machine, tune in mid-break or read the guide, and the show is always at the same point, because each program gets its full running time with its breaks inside it.</p>
        <ul>
          <li>Each break plays the same length every time it airs, with different ads of that length so it still varies. <strong>Ad variety</strong> can also allow slightly shorter ads (the rest of the slot stays black), or play the same ones every time.</li>
          <li>It's on by default. Turn it off box-wide, for one channel, or for one block.</li>
        </ul>
      </section>

      <section>
        <h2>Breaks at the fades</h2>
        <p>A break dropped at a fixed minute usually interrupts a scene. Switch on <span className="menu-path">Line up mid-show breaks with fades</span> and each break inside a show moves to the nearest fade to black, within three minutes by default, so it lands where the show was cut for commercials when it first aired. A break with no fade nearby stays where it was.</p>
        <p>Each file is read once to find its fades. <span className="menu-path">Find fades</span> does every show on channels that break inside shows; <span className="menu-path">Auto-fill › Find act breaks</span> on a channel's titles page does just the files you pick, and a title's <span className="menu-path">Details › End credits</span> can set where its credits start by hand. Expect about half a minute per episode and a few minutes per film. You can stop and carry on later.</p>
      </section>

      <section>
        <h2>Squeezed end credits</h2>
        <p><span className="menu-path">Speed up end credits</span> plays the credits fast beside a promo for what's on next, the way networks squeeze credits to the side, in a choice of four layouts. The same reading that finds fades also finds where a film's credits really start, so the squeeze begins there rather than at a fixed time before the end. The sped-up credits can be muted, kept as they are or turned down.</p>
      </section>

      <section>
        <h2>Fit programs to time slots</h2>
        <p>Real stations started programs on the hour and half hour. With <span className="menu-path">Fit programs to time slots</span> on, box-wide or per channel, every program ends on the next half hour or hour:</p>
        <ul>
          <li>A program that runs a little long is shortened first by speeding up its credits, then by playing it slightly fast, within limits you set, and it opens with a "formatted for television" card.</li>
          <li>A program that runs short gets breaks to fill the gap, from your ad pool or as placeholder slots.</li>
          <li>A 15-minute grid is there for channels of short programs.</li>
        </ul>
        <div className="callout">
          <p><b>Tip.</b> Keep the speed-up at 5% or below. Stations really did this, but above that voices start to sound rushed.</p>
        </div>
      </section>

      <section>
        <h2>Formats: breaks laid out by era</h2>
        <p>A format is a slot type the way a station laid out its half hour: a sitcom, drama hour, movie, news, kids', talk or game show slot, by era from the 1960s to the 2010s, or a cable rerun. It sets how long the program runs, how many breaks there are and how long each is, a cold open before the first one, the station ID after the program, and kids' bumpers and ad limits. Pick one for the box, a channel or a block, or copy one to make your own.</p>
        <ul>
          <li>Breaks are filled to the second: each one is sized to what your ads add up to exactly, and the end credits make up the rest.</li>
          <li>Every ad can say how often it airs, for the whole box or one channel or block. On the TV, <span className="menu-path">Air more</span>, <span className="menu-path">Air less</span> and <span className="menu-path">Never here</span> set it for the ad on screen.</li>
        </ul>
      </section>

      <section>
        <h2>Intros, credits and cutting to fit</h2>
        <p>Comparing a series' episodes finds what they share: the title sequence near the start, the credits and production logos near the end, and a recap made of clips from another episode. It also reads each file's chapters and where its program really ends. Anything it isn't sure of waits in <span className="menu-path">Setup › Library › Review</span>, with a player to accept, move or reject it.</p>
        <p>A fitted slot can then cut the recap, shorten the theme, cut the credits to their last card or drop the logo cards, only when a program needs the time or every time, in the order you choose, the way syndicated reruns were edited. The scene after the last act is never cut.</p>
      </section>

      <section>
        <h2>Generated station IDs, bumpers and network promos</h2>
        <p>A channel with no station ID of its own in the pool gets one made for it at every station ID slot, from its name, number, call letters, city of license and logo. Choose how it looks under <span className="menu-path">Setup › Programming › Station breaks</span>, with a live preview beside the settings, or start from a period look: <strong>Retro cable box</strong>, a converter's <strong>channel readout</strong>, a <strong>public-access character generator</strong> page, an <strong>'80s local station</strong>, a <strong>'90s cable network</strong>, <strong>neon late night</strong> or a <strong>modern network</strong> lower third.</p>
        <ul>
          <li><strong>Style:</strong> the plain "You're watching" bar, a lower third or channel readout over the show, a card over a dimmed picture, a full-screen ident, a blue cable box page, a character generator page, or a different one each time, at every slot or only some of them.</li>
          <li><strong>Look:</strong> a dozen backgrounds (stripes, sunburst, neon grid, starfield, colour bars, cable box blue, your own picture...), panel shape, opacity and trim, scan lines, VHS tracking, film grain and other picture effects, nine kinds of lettering with shadow, outline, glow, 3-D or chrome, and colours from the channel, the theme, your own or a different pair each time.</li>
          <li><strong>Words:</strong> your own main line, slogans (several, to rotate), a legal-ID small print line, the time and what's on next.</li>
          <li><strong>Motion and sound:</strong> twelve ways in and six ways out at three speeds, a slow push and pulse while it's up, and a choice of jingles (or your own file), with the show's sound turned down or off under a covering ident.</li>
        </ul>
        <p>The show keeps running underneath a station ID, so nothing in the schedule moves. <strong>Generated bump-ins and bump-outs</strong> ("We'll be right back", "Now back to...") and <strong>network promos</strong> (a headline, what's coming up and when, and an end card) go inside the ad breaks instead, where the show is already paused, so they take real time like any spot. A channel can change any of it on its <span className="menu-path">Programming › Station ID</span> and <span className="menu-path">Ads</span> pages, and a schedule block, a marathon say, can have its own. The lower third and channel readout can be placed anywhere in the live layout editor (<kbd>O</kbd>).</p>
      </section>

      <section>
        <h2>Skip a break, or inspect one</h2>
        <p>Press <kbd>Q</kbd> (the blue button on a remote) to skip the break you're in. Like a DVR skipping ads, it moves you ahead to where the break ends and the show comes back. You choose whether <kbd>Q</kbd> works always, only in the time machine, or never. In the time machine, <kbd>\</kbd> jumps to a few seconds before a break ends, so you can check the cut back without sitting through the ads. In setup, <span className="menu-path">Air check</span> is a console that shows, for any channel and time, which source, block, show position and break policy the schedule resolves to and why, with the eligible pool entries and buttons to step to the previous or next boundary. <span className="menu-path">Force on TV</span> previews one entry without changing the real schedule.</p>
      </section>

      <section className="where">
        <h2>Where to find it</h2>
        <ul>
          <li>How often breaks come, how long they run (a count, or about a length), a cap on ad minutes per hour, the first break no earlier than a few minutes in, where they go and which ads fill them: <span className="menu-path">Setup › Programming › Ad breaks</span>. An ad can air only in a season (between two dates, or from a holiday) from its entry in the pool. Named break patterns: <span className="menu-path">Setup › Programming › Presets</span>.</li>
          <li>End credits, fitting to time slots, formats, station breaks, flows and the pool: their own pages under <span className="menu-path">Setup › Breaks</span>.</li>
          <li>A channel's own values for any of these: the channel's <span className="menu-path">Breaks</span> page, with the same pages and cards. A schedule block's own: its <span className="menu-path">Settings</span> button.</li>
          <li>Which channels and blocks set their own values: the line under each Breaks page's title.</li>
          <li>On a remote: <span className="menu-path">Setup › Breaks</span> in the TV menu.</li>
        </ul>
      </section>
    </FeatureLayout>
  );
}
