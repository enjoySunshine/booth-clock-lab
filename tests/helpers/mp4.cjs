// Reads baseMediaDecodeTime and sample durations from the moof box of a fMP4 media segment
function readMoof(buffer) {
    const view = new DataView(buffer);
    const moof = { decodeTime: undefined, sampleDurations: [] };

    (function readBoxes(offset, end) {
        while (offset + 8 <= end) {
            const size = view.getUint32(offset);
            const type = String.fromCharCode(...new Uint8Array(buffer, offset + 4, 4));
            if (type === 'moof' || type === 'traf') {
                readBoxes(offset + 8, offset + size);
            } else if (type === 'tfdt') {
                // tfdt version 0 stores a uint32 baseMediaDecodeTime at offset + 12;
                // version 1 stores a uint64 (high word at +12, low word at +16).
                const version = new Uint8Array(buffer, offset + 8, 1)[0];
                if (version === 1) {
                    moof.decodeTime = view.getUint32(offset + 12) * 4294967296
                                     + view.getUint32(offset + 16);
                } else {
                    moof.decodeTime = view.getUint32(offset + 12);
                }
            } else if (type === 'trun') {
                // 16 bytes per sample after sample_count and data_offset, sample_duration first
                const sampleCount = view.getUint32(offset + 12);
                for (let i = 0; i < sampleCount; i++) {
                    moof.sampleDurations.push(view.getUint32(offset + 20 + i * 16));
                }
            }
            offset += size;
        }
    })(0, buffer.byteLength);

    return moof;
}

module.exports = { readMoof };
