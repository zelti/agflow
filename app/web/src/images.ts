import { reactive } from "vue";
import { t } from "./i18n.ts";

export const MAX_IMAGES = 5;
/** Longest side sent: a phone screenshot stays readable, and it is quick to upload and cheap in quota. */
const MAX_SIDE = 2000;
/** A PNG up to this size goes as it is drawn (sharp text); a bigger one goes as JPEG. */
const PNG_CHARS = 1_400_000;

/** The picture made smaller, as a data: URL. Drawing it again also drops its metadata (where a photo was taken). */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const draw = canvas.getContext("2d")!;
  draw.fillStyle = "#fff";
  draw.fillRect(0, 0, canvas.width, canvas.height);
  draw.imageSmoothingQuality = "high";
  draw.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  if (file.type === "image/png") {
    const png = canvas.toDataURL("image/png");
    if (png.length <= PNG_CHARS) return png;
  }
  return canvas.toDataURL("image/jpeg", 0.88);
}

let lastId = 0;

/** The pictures picked for a message that is not sent yet. */
export class ImageDraft {
  items: { id: number; url: string }[] = [];
  /** Pictures being made smaller. */
  busy = 0;
  error = "";

  async add(files: Iterable<File>): Promise<void> {
    this.error = "";
    for (const file of files) {
      if (this.items.length + this.busy >= MAX_IMAGES) return void (this.error = t("images.max", { n: MAX_IMAGES }));
      this.busy++;
      try {
        this.items.push({ id: lastId++, url: await shrink(file) });
      } catch {
        this.error = t("images.unreadable", { name: file.name });
      } finally {
        this.busy--;
      }
    }
  }

  /** Pictures pasted in the text box; pasted text goes on as always. */
  paste(event: ClipboardEvent): void {
    const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    void this.add(files);
  }

  remove(id: number): void {
    this.items = this.items.filter((i) => i.id !== id);
    this.error = "";
  }

  clear(): void {
    this.items = [];
    this.error = "";
  }

  /** What the API takes: nothing, or the base64 of each. */
  body(): { images?: { data: string }[] } {
    return this.items.length ? { images: this.items.map((i) => ({ data: i.url.slice(i.url.indexOf(",") + 1) })) } : {};
  }
}

export const imageDraft = () => reactive(new ImageDraft());
