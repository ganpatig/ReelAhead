// Changes to the sound. As long as nothing is changed, it goes straight from the browser to
// the speakers.

export interface SoundState {
  /** 1 is what the video has. */
  boost: number;
  /** Speech in front of everything else. */
  voices: boolean;
  /** Quiet and loud parts come closer together. */
  night: boolean;
  mono: boolean;
  /** Milliseconds later than the picture. */
  delay: number;
}

export const PLAIN: SoundState = {boost: 1, voices: false, night: false, mono: false, delay: 0};

export class Sound {
  state: SoundState = {...PLAIN};
  private context: AudioContext | null = null;
  private delay!: DelayNode;
  private low!: BiquadFilterNode;
  private middle!: BiquadFilterNode;
  private press!: DynamicsCompressorNode;
  private gain!: GainNode;

  constructor(private readonly video: HTMLVideoElement) {}

  get isPlain(): boolean {
    return JSON.stringify(this.state) === JSON.stringify(PLAIN);
  }

  set(change: Partial<SoundState>): void {
    this.state = {...this.state, ...change};
    if (!this.context && this.isPlain) return;
    if (!this.context) this.build();
    const {boost, voices, night, mono, delay} = this.state;
    const {context} = this;
    const now = context!.currentTime;
    this.delay.delayTime.setTargetAtTime(delay / 1000, now, 0.02);
    this.low.gain.setTargetAtTime(voices ? -9 : 0, now, 0.05);
    this.middle.gain.setTargetAtTime(voices ? 6 : 0, now, 0.05);
    this.press.ratio.setTargetAtTime(night ? 8 : 1, now, 0.05);
    this.press.threshold.setTargetAtTime(night ? -38 : 0, now, 0.05);
    // What is pressed together gets quieter, so it is lifted again.
    this.gain.gain.setTargetAtTime(boost * (night ? 1.7 : 1), now, 0.03);
    this.gain.channelCount = mono ? 1 : 2;
    this.gain.channelCountMode = mono ? 'explicit' : 'max';
    void context!.resume();
  }

  private build(): void {
    const c = this.context = new AudioContext({latencyHint: 'playback'});
    this.delay = c.createDelay(2);
    this.low = new BiquadFilterNode(c, {type: 'lowshelf', frequency: 180, gain: 0});
    this.middle = new BiquadFilterNode(c, {type: 'peaking', frequency: 2400, Q: 0.7, gain: 0});
    this.press = new DynamicsCompressorNode(c, {ratio: 1, threshold: 0, knee: 12, attack: 0.005, release: 0.2});
    this.gain = c.createGain();
    c.createMediaElementSource(this.video).connect(this.delay).connect(this.low).connect(this.middle).connect(this.press).connect(this.gain).connect(c.destination);
    // The browser may want a click first.
    addEventListener('pointerdown', () => void c.resume(), {capture: true});
    this.video.addEventListener('play', () => void c.resume());
  }
}
