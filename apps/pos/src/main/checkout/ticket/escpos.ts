/** Code page 858 is the one of Spanish on Epson printers: it has the accents and the inverted marks. */
const CODE_PAGE_858_NUMBER = 19;

/** The bytes of the characters of Spanish that ASCII does not have. */
const CODE_PAGE_858: Readonly<Record<string, number>> = {
  á: 0xa0,
  é: 0x82,
  í: 0xa1,
  ó: 0xa2,
  ú: 0xa3,
  ñ: 0xa4,
  Ñ: 0xa5,
  ü: 0x81,
  Ü: 0x9a,
  Á: 0xb5,
  É: 0x90,
  Í: 0xd6,
  Ó: 0xe0,
  Ú: 0xe9,
  '¿': 0xa8,
  '¡': 0xad,
};

const ESC = 0x1b;
const GS = 0x1d;
/** The largest factor a printer multiplies a letter by. */
const MAX_TEXT_SCALE = 8;
const LINE_FEED = 0x0a;
const SPACE = 0x20;
const QUESTION_MARK = 0x3f;
const FIRST_PRINTABLE = 0x20;
const LAST_ASCII = 0x7e;
const MAX_BYTE = 255;
const QR_MODULE_SIZE = 6;
const MAX_QR_MODULE_SIZE = 16;
const MAX_QR_DATA = 300;
const QR_STORE_HEADER = 3;

/** Where the text sits on the paper. */
export type Alignment = 'left' | 'center' | 'right';

const ALIGNMENT_CODES: Readonly<Record<Alignment, number>> = { left: 0, center: 1, right: 2 };

/**
 * Builds the ESC/POS bytes of a job, which is what the ticket printer understands. Text never carries a command: a
 * control character in a product name becomes a space, so a name cannot open the drawer or cut the paper.
 */
export class EscPosBuilder {
  readonly #bytes: number[] = [];

  /**
   * Resets the printer and chooses the code page of Spanish. Every job starts with this, so the settings of a
   * previous job cannot leak into it.
   *
   * @returns this builder
   */
  initialize(): this {
    return this.#command(ESC, 0x40, ESC, 0x74, CODE_PAGE_858_NUMBER);
  }

  /**
   * Sets where the following text sits.
   *
   * @param alignment left, center, or right
   * @returns this builder
   */
  align(alignment: Alignment): this {
    return this.#command(ESC, 0x61, ALIGNMENT_CODES[alignment]);
  }

  /**
   * Turns bold on or off.
   *
   * @param isOn whether the following text is bold
   * @returns this builder
   */
  bold(isOn: boolean): this {
    return this.#command(ESC, 0x45, isOn ? 1 : 0);
  }

  /**
   * Doubles the width and the height of the following text, or puts them back.
   *
   * @param isOn whether the following text is double size
   * @returns this builder
   */
  doubleSize(isOn: boolean): this {
    return this.#command(GS, 0x21, isOn ? 0x11 : 0x00);
  }

  /**
   * Chooses the font of the following text (ESC M). Font B is narrower, so a line holds more letters.
   *
   * @param font `a` for the usual font, `b` for the narrow one
   * @returns this builder
   */
  font(font: 'a' | 'b'): this {
    return this.#command(ESC, 0x4d, font === 'a' ? 0 : 1);
  }

  /**
   * Sets how many times wider and taller than normal the following text prints (GS !).
   *
   * @param width from 1 to 8
   * @param height from 1 to 8
   * @returns this builder
   * @throws RangeError if a factor is not between 1 and 8
   */
  textSize(width: number, height: number): this {
    for (const factor of [width, height]) {
      if (!Number.isInteger(factor) || factor < 1 || factor > MAX_TEXT_SCALE) {
        throw new RangeError(`Expected a size between 1 and ${MAX_TEXT_SCALE}, got ${factor}`);
      }
    }
    return this.#command(GS, 0x21, ((width - 1) << 4) | (height - 1));
  }

  /**
   * Writes text and ends the line.
   *
   * @param text the text. Characters that the code page cannot draw print as a question mark.
   * @returns this builder
   */
  line(text: string): this {
    for (const character of text) {
      this.#bytes.push(encodeCharacter(character));
    }
    this.#bytes.push(LINE_FEED);
    return this;
  }

  /**
   * Prints a QR code (GS ( k, model 2, error correction M), the way Epson-compatible ticket printers draw it. Only
   * plain ASCII is allowed, which is all a URL needs.
   *
   * @param data the text the QR holds
   * @param moduleSize the width of each dot, from 1 to 16
   * @returns this builder
   * @throws RangeError if the text is empty, too long or not ASCII, or the size is out of range
   */
  qrCode(data: string, moduleSize = QR_MODULE_SIZE): this {
    if (data.length === 0 || data.length > MAX_QR_DATA || !/^[ -~]+$/u.test(data)) {
      throw new RangeError('A QR code holds between 1 and 300 printable ASCII characters');
    }
    if (!Number.isInteger(moduleSize) || moduleSize < 1 || moduleSize > MAX_QR_MODULE_SIZE) {
      throw new RangeError(`Expected a QR module size between 1 and ${MAX_QR_MODULE_SIZE}, got ${moduleSize}`);
    }
    const stored = data.length + QR_STORE_HEADER;
    this.#command(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0);
    this.#command(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, moduleSize);
    this.#command(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31);
    this.#command(GS, 0x28, 0x6b, stored % 256, Math.floor(stored / 256), 0x31, 0x50, 0x30);
    for (const character of data) {
      this.#bytes.push(character.charCodeAt(0));
    }
    return this.#command(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);
  }

  /**
   * Feeds paper.
   *
   * @param lines how many lines, from 0 to 255
   * @returns this builder
   * @throws RangeError if the number does not fit in one byte
   */
  feed(lines: number): this {
    if (!Number.isInteger(lines) || lines < 0 || lines > MAX_BYTE) {
      throw new RangeError(`Expected between 0 and ${MAX_BYTE} lines to feed, got ${lines}`);
    }
    return this.#command(ESC, 0x64, lines);
  }

  /**
   * Feeds the paper to the cutter and cuts it.
   *
   * @returns this builder
   */
  cut(): this {
    return this.#command(GS, 0x56, 0x42, 0);
  }

  /**
   * Sends the pulse that opens the cash drawer. The drawer hangs from the printer, so the command goes in a print job:
   * pin 2, on for 50 ms and off for 500 ms (the units are 2 ms), which is what the usual drawers expect.
   *
   * @returns this builder
   */
  openDrawer(): this {
    return this.#command(ESC, 0x70, 0, 25, 250);
  }

  /**
   * Gives the bytes of the job.
   *
   * @returns a copy, so changing it does not change the builder
   */
  toBytes(): Uint8Array {
    return Uint8Array.from(this.#bytes);
  }

  #command(...bytes: number[]): this {
    this.#bytes.push(...bytes);
    return this;
  }
}

function encodeCharacter(character: string): number {
  const special = CODE_PAGE_858[character];
  if (special !== undefined) {
    return special;
  }
  const code = character.codePointAt(0) ?? QUESTION_MARK;
  if (code < FIRST_PRINTABLE) {
    return SPACE;
  }
  return code <= LAST_ASCII ? code : QUESTION_MARK;
}
