// Changes to the picture. Without any, the browser can hand it to the screen untouched.

export interface PictureState {
  /** 100 is what the video has. */
  brightness: number;
  contrast: number;
  color: number;
  /** All of it, the whole area, or stretched to it. */
  fit: 'contain' | 'cover' | 'fill';
  mirrored: boolean;
  /** Degrees. */
  turn: number;
}

export const NATURAL: PictureState = {brightness: 100, contrast: 100, color: 100, fit: 'contain', mirrored: false, turn: 0};

export class Picture {
  state: PictureState = {...NATURAL};

  constructor(private readonly video: HTMLVideoElement) {}

  get isNatural(): boolean {
    return JSON.stringify(this.state) === JSON.stringify(NATURAL);
  }

  set(change: Partial<PictureState>): void {
    this.state = {...this.state, ...change};
    const {brightness, contrast, color, fit, mirrored, turn} = this.state;
    const {style} = this.video;
    style.filter = brightness === 100 && contrast === 100 && color === 100 ? '' : `brightness(${brightness}%) contrast(${contrast}%) saturate(${color}%)`;
    style.objectFit = fit;
    const isAcross = turn % 180 !== 0;
    style.width = isAcross ? '100vh' : '';
    style.height = isAcross ? '100vw' : '';
    style.transform = [isAcross ? 'translate(calc((100vw - 100vh) / 2), calc((100vh - 100vw) / 2))' : '', turn ? `rotate(${turn}deg)` : '', mirrored ? 'scaleX(-1)' : ''].join(' ').trim();
  }

  /** What is shown right now, with the changes, in full size. */
  async take(): Promise<Blob | null> {
    const {video} = this;
    const {videoWidth: w, videoHeight: h} = video;
    if (!w) return null;
    const isAcross = this.state.turn % 180 !== 0;
    const canvas = new OffscreenCanvas(isAcross ? h : w, isAcross ? w : h);
    const g = canvas.getContext('2d')!;
    g.filter = video.style.filter || 'none';
    g.translate(canvas.width / 2, canvas.height / 2);
    g.rotate(this.state.turn * Math.PI / 180);
    if (this.state.mirrored) g.scale(-1, 1);
    g.drawImage(video, -w / 2, -h / 2);
    return canvas.convertToBlob({type: 'image/png'}).catch(() => null);
  }
}
