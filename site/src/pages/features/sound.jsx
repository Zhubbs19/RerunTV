// The Sound feature page (#/features/sound).
import { FEATURES } from '../../site.js';
import { FeatureLayout } from '../../components/Layout.jsx';

const PAGE = FEATURES.find((page) => page.slug === 'sound');

/**
 * Renders the Sound page.
 * @returns {JSX.Element} The page.
 */
export default function SoundPage() {
  return (
    <FeatureLayout page={PAGE}>
      <section>
        <h2>Two volumes: shows and commercials</h2>
        <p>The box keeps separate levels for your shows and for commercials and bumpers, each a percentage you can adjust live with <kbd>+</kbd> and <kbd>−</kbd>. Turn the commercials up if your ads always sound quiet, or down if they blast. Any channel or block can set its own volume, which overrides both.</p>
        <p><kbd>M</kbd> mutes and unmutes.</p>
      </section>

      <section>
        <h2>The volume leveler</h2>
        <p>Files from different sources are rarely mastered to the same loudness, and commercials are mastered loudest of all. The leveler measures each file end to end once in the background and turns everything to one house level, picked from your own shows, so a loud ad no longer jumps out:</p>
        <ul>
          <li><strong>On</strong> evens out shows, movies and commercials, file to file.</li>
          <li><strong>Smooth</strong> also evens out loud scenes inside a show, using each file's loudness curve.</li>
        </ul>
        <p>The house level sits low enough that nothing has to be raised past what the player can do; turn the TV up a little once and it stays even. A file not measured yet starts at a typical ad's or show's level, never at full volume.</p>
      </section>

      <section>
        <h2>An old TV speaker</h2>
        <p>The vintage audio filter softens the sound a little and can add a faint hum and mechanical clicks. A separate plug-in adds ambient texture (tape hiss, static, carrier hum) that follows the active theme.</p>
        <p>The box's own sound effects, such as the channel click, volume tick and power thunk, are synthesized as they play. There are no audio files to replace.</p>
        <p><span className="menu-path">Remote button sound</span> (<span className="menu-path">Setup › Picture &amp; sound › Sound</span>) adds a short beep or click to every remote or controller press, the way some cable boxes did. It's off unless you turn it on.</p>
      </section>

      <section>
        <h2>Second audio program</h2>
        <p><kbd>Shift</kbd> + <kbd>M</kbd> cycles the audio mode through stereo, mono and SAP. With the SAP plug-in on, <kbd>U</kbd> switches between a file's own audio tracks, such as a dubbed language, when it has more than one.</p>
      </section>

      <section>
        <h2>Pick the speakers</h2>
        <p>On a PC with more than one audio output, RerunTV can send its sound to a particular device, such as the TV's speakers over HDMI, while the rest of the computer uses another. It can also open on a particular screen.</p>
      </section>

      <section className="where">
        <h2>Where to find it</h2>
        <ul>
          <li>Volumes, the leveler and how loud it aims, the vintage filter and the output device: <span className="menu-path">Setup › Picture &amp; sound › Sound</span>.</li>
          <li>A channel's own volume: the channel's settings in <span className="menu-path">Setup › Channels</span>.</li>
        </ul>
      </section>
    </FeatureLayout>
  );
}
