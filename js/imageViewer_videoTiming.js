// Local MP4/MOV drops have no server probe. Read the video track's time-to-sample
// table with small Blob slices, skipping media data even when moov comes last.
export async function droppedVideoTiming(file) {
    if (!/\.(mp4|m4v|mov)$/i.test(file.name)) return null;
    const read = async (start, size) => new DataView(await file.slice(start, start + size).arrayBuffer());
    let budget = 256;
    async function* boxes(start, end) {
        while (start + 8 <= end && budget-- > 0) {
            const h = await read(start, 16);
            const type = String.fromCharCode(...new Uint8Array(h.buffer, 4, 4));
            const size = h.getUint32(0);
            const header = size === 1 ? 16 : 8;
            const length = size === 1 ? Number(h.getBigUint64(8)) : size || end - start;
            if (length < header || length > end - start) return;
            yield { type, start: start + header, end: start + length };
            start += length;
        }
    }
    async function find(parent, type) {
        if (parent) for await (const box of boxes(parent.start, parent.end)) {
            if (box.type === type) return box;
        }
    }
    try {
        const movie = await find({ start: 0, end: file.size }, "moov");
        if (!movie) return null;
        for await (const track of boxes(movie.start, movie.end)) {
            if (track.type !== "trak") continue;
            const media = await find(track, "mdia");
            const handler = await find(media, "hdlr");
            if (!handler || (await read(handler.start, 12)).getUint32(8) !== 0x76696465) continue; // vide
            const mdhd = await find(media, "mdhd");
            const table = await find(await find(media, "minf"), "stbl");
            const stts = await find(table, "stts");
            if (!mdhd || !stts || stts.end - stts.start < 16) continue;
            const clock = await read(mdhd.start, 24);
            const scale = clock.getUint32(clock.getUint8(0) === 1 ? 20 : 12);
            const timing = await read(stts.start, 16);
            if (timing.getUint32(4) !== 1) continue; // Only a constant rate has one sample duration.
            const frames = timing.getUint32(8), delta = timing.getUint32(12);
            if (frames && scale && delta) return { frames, fps: scale / delta };
        }
    } catch (_) { /* Unreadable metadata: let the browser try the file normally. */ }
    return null;
}
