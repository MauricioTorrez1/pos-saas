package io.github.mauriciotorrez1.pos.core.repairs.photos;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.CRC32;

/** Small, structurally valid images for the tests, with or without the metadata the core removes. */
final class PhotoSamples {

    private PhotoSamples() {
    }

    /**
     * A JPEG with a JFIF header, a quantization table and the start of its data.
     *
     * @param withMetadata whether it carries an EXIF segment with a GPS mark and a comment
     * @return the file
     */
    static byte[] jpeg(boolean withMetadata) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.writeBytes(new byte[] {(byte) 0xFF, (byte) 0xD8});
        segment(out, 0xE0, "JFIF\0\1\1\0\0\1\0\1\0\0".getBytes(StandardCharsets.ISO_8859_1));
        if (withMetadata) {
            segment(out, 0xE1, "Exif\0\0GPSLatitude=19.4326".getBytes(StandardCharsets.ISO_8859_1));
            segment(out, 0xFE, "taken at home".getBytes(StandardCharsets.ISO_8859_1));
        }
        segment(out, 0xDB, new byte[65]);
        out.writeBytes(new byte[] {(byte) 0xFF, (byte) 0xDA, 0, 2, 0x11, 0x22, 0x33, (byte) 0xFF, (byte) 0xD9});
        return out.toByteArray();
    }

    /**
     * A PNG of one pixel.
     *
     * @param withMetadata whether it carries a text chunk and an EXIF chunk
     * @return the file
     */
    static byte[] png(boolean withMetadata) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.writeBytes(new byte[] {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'});
        chunk(out, "IHDR", new byte[] {0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0});
        if (withMetadata) {
            chunk(out, "tEXt", "Location\0Casa".getBytes(StandardCharsets.ISO_8859_1));
            chunk(out, "eXIf", "MM\0*GPS".getBytes(StandardCharsets.ISO_8859_1));
        }
        chunk(out, "IDAT", new byte[] {0x78, (byte) 0x9C, 0x63, 0x60, 0x60, 0x60, 0, 0, 0, 4, 0, 1});
        chunk(out, "IEND", new byte[0]);
        return out.toByteArray();
    }

    /**
     * An extended WebP.
     *
     * @param withMetadata whether it carries EXIF and XMP chunks and announces them in its header
     * @return the file
     */
    static byte[] webp(boolean withMetadata) {
        ByteArrayOutputStream chunks = new ByteArrayOutputStream();
        byte[] header = new byte[10];
        header[0] = (byte) (withMetadata ? 0x0C : 0x00);
        riffChunk(chunks, "VP8X", header);
        riffChunk(chunks, "VP8L", new byte[] {0x2F, 0, 0, 0, 0});
        if (withMetadata) {
            riffChunk(chunks, "EXIF", "MM\0*GPS".getBytes(StandardCharsets.ISO_8859_1));
            riffChunk(chunks, "XMP ", "<x:xmpmeta/>".getBytes(StandardCharsets.ISO_8859_1));
        }
        byte[] body = chunks.toByteArray();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.writeBytes("RIFF".getBytes(StandardCharsets.US_ASCII));
        littleEndian(out, body.length + 4);
        out.writeBytes("WEBP".getBytes(StandardCharsets.US_ASCII));
        out.writeBytes(body);
        return out.toByteArray();
    }

    /**
     * A JPEG of about the given size, for the limits.
     *
     * @param size how many bytes
     * @return the file
     */
    static byte[] jpegOfSize(int size) {
        byte[] small = jpeg(false);
        byte[] big = new byte[size];
        System.arraycopy(small, 0, big, 0, small.length);
        return big;
    }

    private static void segment(ByteArrayOutputStream out, int marker, byte[] data) {
        out.write(0xFF);
        out.write(marker);
        int length = data.length + 2;
        out.write(length >>> 8);
        out.write(length & 0xFF);
        out.writeBytes(data);
    }

    private static void chunk(ByteArrayOutputStream out, String type, byte[] data) {
        byte[] typeBytes = type.getBytes(StandardCharsets.US_ASCII);
        out.write(data.length >>> 24);
        out.write((data.length >>> 16) & 0xFF);
        out.write((data.length >>> 8) & 0xFF);
        out.write(data.length & 0xFF);
        out.writeBytes(typeBytes);
        out.writeBytes(data);
        CRC32 crc = new CRC32();
        crc.update(typeBytes);
        crc.update(data);
        long value = crc.getValue();
        out.write((int) (value >>> 24) & 0xFF);
        out.write((int) (value >>> 16) & 0xFF);
        out.write((int) (value >>> 8) & 0xFF);
        out.write((int) value & 0xFF);
    }

    private static void riffChunk(ByteArrayOutputStream out, String type, byte[] data) {
        out.writeBytes(type.getBytes(StandardCharsets.US_ASCII));
        littleEndian(out, data.length);
        out.writeBytes(data);
        if (data.length % 2 == 1) {
            out.write(0);
        }
    }

    private static void littleEndian(ByteArrayOutputStream out, int value) {
        out.write(value & 0xFF);
        out.write((value >>> 8) & 0xFF);
        out.write((value >>> 16) & 0xFF);
        out.write((value >>> 24) & 0xFF);
    }
}
