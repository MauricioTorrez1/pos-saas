package io.github.mauriciotorrez1.pos.core.repairs.photos;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Optional;
import java.util.Set;

/**
 * Reads the real type of an uploaded photo from its first bytes and removes the metadata that could carry where it was taken
 * (F2-18, ADR 0164). The register already re-encodes every photo, which drops EXIF; this is the second line, for a register
 * that does not, or for anything that only claims to be one.
 */
final class PhotoImage {

    /** The JPEG markers removed: APP1 (EXIF and XMP), APP13 (IPTC) and comments. */
    private static final Set<Integer> JPEG_DROPPED_MARKERS = Set.of(0xE1, 0xED, 0xFE);
    /** The PNG chunks removed: EXIF, free text and the time of the last change. */
    private static final Set<String> PNG_DROPPED_CHUNKS = Set.of("eXIf", "tEXt", "iTXt", "zTXt", "tIME");
    /** The WebP chunks removed, and the flags of the extended header that announce them. */
    private static final Set<String> WEBP_DROPPED_CHUNKS = Set.of("EXIF", "XMP ");
    private static final int WEBP_EXIF_FLAG = 0x08;
    private static final int WEBP_XMP_FLAG = 0x04;
    private static final byte[] PNG_SIGNATURE = {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'};

    /** The types a photo may have, with the extension of its object. */
    enum Kind {
        JPEG("image/jpeg", "jpg"),
        PNG("image/png", "png"),
        WEBP("image/webp", "webp");

        private final String contentType;
        private final String extension;

        Kind(String contentType, String extension) {
            this.contentType = contentType;
            this.extension = extension;
        }

        /**
         * @return the media type, such as {@code image/jpeg}
         */
        String contentType() {
            return contentType;
        }

        /**
         * @return the extension of the stored object, without the dot
         */
        String extension() {
            return extension;
        }

        /**
         * Finds the kind of a declared media type.
         *
         * @param contentType the {@code Content-Type} the register sent, parameters allowed
         * @return the kind, or empty for any other type
         */
        static Optional<Kind> ofContentType(String contentType) {
            if (contentType == null) {
                return Optional.empty();
            }
            String bare = contentType.split(";", 2)[0].strip().toLowerCase(java.util.Locale.ROOT);
            return Arrays.stream(values()).filter(kind -> kind.contentType.equals(bare)).findFirst();
        }
    }

    /** The image is not a JPEG, PNG or WebP, or it is broken. */
    static final class InvalidImageException extends RuntimeException {

        private static final long serialVersionUID = 1L;

        InvalidImageException(String message) {
            super(message);
        }
    }

    private PhotoImage() {
    }

    /**
     * Tells the kind of an image from its first bytes, whatever it claims to be.
     *
     * @param bytes the file
     * @return the kind, or empty if it is none of the allowed ones
     */
    static Optional<Kind> sniff(byte[] bytes) {
        if (bytes.length >= 3 && (bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8 && (bytes[2] & 0xFF) == 0xFF) {
            return Optional.of(Kind.JPEG);
        }
        if (bytes.length >= PNG_SIGNATURE.length && Arrays.equals(bytes, 0, PNG_SIGNATURE.length, PNG_SIGNATURE, 0, PNG_SIGNATURE.length)) {
            return Optional.of(Kind.PNG);
        }
        if (bytes.length >= 12 && ascii(bytes, 0, 4).equals("RIFF") && ascii(bytes, 8, 4).equals("WEBP")) {
            return Optional.of(Kind.WEBP);
        }
        return Optional.empty();
    }

    /**
     * Returns the same image without the metadata that could reveal a place, a person or a date.
     *
     * @param kind  what {@link #sniff} found
     * @param bytes the file
     * @return the cleaned file
     * @throws InvalidImageException if the structure of the file is broken
     */
    static byte[] stripMetadata(Kind kind, byte[] bytes) {
        try {
            return switch (kind) {
                case JPEG -> stripJpeg(bytes);
                case PNG -> stripPng(bytes);
                case WEBP -> stripWebp(bytes);
            };
        } catch (IndexOutOfBoundsException broken) {
            throw new InvalidImageException("The image is cut or broken");
        }
    }

    private static byte[] stripJpeg(byte[] bytes) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(bytes.length);
        out.write(bytes, 0, 2);
        int position = 2;
        while (position < bytes.length) {
            if ((bytes[position] & 0xFF) != 0xFF) {
                throw new InvalidImageException("The image has a broken JPEG segment");
            }
            int marker = bytes[position + 1] & 0xFF;
            if (marker == 0xFF) {
                // A fill byte before the marker.
                position++;
                continue;
            }
            if (marker == 0xDA || marker == 0xD9) {
                // The compressed data starts (or the image ends): no metadata can follow, so the rest is copied whole.
                out.write(bytes, position, bytes.length - position);
                return out.toByteArray();
            }
            if (marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
                out.write(bytes, position, 2);
                position += 2;
                continue;
            }
            int length = ((bytes[position + 2] & 0xFF) << 8) | (bytes[position + 3] & 0xFF);
            int end = position + 2 + length;
            if (length < 2 || end > bytes.length) {
                throw new InvalidImageException("The image has a broken JPEG segment");
            }
            if (!JPEG_DROPPED_MARKERS.contains(marker)) {
                out.write(bytes, position, end - position);
            }
            position = end;
        }
        throw new InvalidImageException("The JPEG image has no data");
    }

    private static byte[] stripPng(byte[] bytes) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(bytes.length);
        out.write(bytes, 0, PNG_SIGNATURE.length);
        int position = PNG_SIGNATURE.length;
        while (position < bytes.length) {
            long length = readIntBigEndian(bytes, position) & 0xFFFF_FFFFL;
            String type = ascii(bytes, position + 4, 4);
            long end = position + 12 + length;
            if (end > bytes.length) {
                throw new InvalidImageException("The image has a broken PNG chunk");
            }
            if (!PNG_DROPPED_CHUNKS.contains(type)) {
                out.write(bytes, position, (int) (end - position));
            }
            position = (int) end;
            if (type.equals("IEND")) {
                return out.toByteArray();
            }
        }
        throw new InvalidImageException("The PNG image has no end");
    }

    private static byte[] stripWebp(byte[] bytes) {
        ByteArrayOutputStream body = new ByteArrayOutputStream(bytes.length);
        int position = 12;
        while (position + 8 <= bytes.length) {
            String type = ascii(bytes, position, 4);
            long size = readIntLittleEndian(bytes, position + 4) & 0xFFFF_FFFFL;
            long end = position + 8 + size + (size % 2);
            if (position + 8 + size > bytes.length) {
                throw new InvalidImageException("The image has a broken WebP chunk");
            }
            int stop = (int) Math.min(end, bytes.length);
            if (!WEBP_DROPPED_CHUNKS.contains(type)) {
                byte[] chunk = Arrays.copyOfRange(bytes, position, stop);
                if (type.equals("VP8X") && size >= 1) {
                    chunk[8] = (byte) (chunk[8] & ~(WEBP_EXIF_FLAG | WEBP_XMP_FLAG));
                }
                body.write(chunk, 0, chunk.length);
            }
            position = stop;
        }
        byte[] chunks = body.toByteArray();
        if (chunks.length == 0) {
            throw new InvalidImageException("The WebP image has no data");
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream(chunks.length + 12);
        out.writeBytes("RIFF".getBytes(StandardCharsets.US_ASCII));
        int riffSize = chunks.length + 4;
        out.write(riffSize & 0xFF);
        out.write((riffSize >>> 8) & 0xFF);
        out.write((riffSize >>> 16) & 0xFF);
        out.write((riffSize >>> 24) & 0xFF);
        out.writeBytes("WEBP".getBytes(StandardCharsets.US_ASCII));
        out.writeBytes(chunks);
        return out.toByteArray();
    }

    private static String ascii(byte[] bytes, int offset, int length) {
        if (offset + length > bytes.length) {
            throw new IndexOutOfBoundsException(offset + length);
        }
        return new String(bytes, offset, length, StandardCharsets.US_ASCII);
    }

    private static int readIntBigEndian(byte[] bytes, int offset) {
        return ((bytes[offset] & 0xFF) << 24) | ((bytes[offset + 1] & 0xFF) << 16) | ((bytes[offset + 2] & 0xFF) << 8)
                | (bytes[offset + 3] & 0xFF);
    }

    private static int readIntLittleEndian(byte[] bytes, int offset) {
        return (bytes[offset] & 0xFF) | ((bytes[offset + 1] & 0xFF) << 8) | ((bytes[offset + 2] & 0xFF) << 16)
                | ((bytes[offset + 3] & 0xFF) << 24);
    }
}
