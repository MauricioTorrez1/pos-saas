package io.github.mauriciotorrez1.pos.core.repairs.photos;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.core.repairs.photos.PhotoImage.InvalidImageException;
import io.github.mauriciotorrez1.pos.core.repairs.photos.PhotoImage.Kind;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

/** The real type of a photo and the removal of its metadata (F2-18, ADR 0164). */
class PhotoImageTest {

    @Test
    void theTypeComesFromTheFirstBytesNotFromTheName() {
        assertThat(PhotoImage.sniff(PhotoSamples.jpeg(false))).contains(Kind.JPEG);
        assertThat(PhotoImage.sniff(PhotoSamples.png(false))).contains(Kind.PNG);
        assertThat(PhotoImage.sniff(PhotoSamples.webp(false))).contains(Kind.WEBP);
        assertThat(PhotoImage.sniff("<svg xmlns='http://www.w3.org/2000/svg'/>".getBytes(StandardCharsets.UTF_8))).isEmpty();
        assertThat(PhotoImage.sniff("GIF89a".getBytes(StandardCharsets.US_ASCII))).isEmpty();
        assertThat(PhotoImage.sniff(new byte[0])).isEmpty();
    }

    @Test
    void theDeclaredTypeIsReadWithoutParametersOrCase() {
        assertThat(Kind.ofContentType("IMAGE/JPEG; charset=binary")).contains(Kind.JPEG);
        assertThat(Kind.ofContentType("image/gif")).isEmpty();
        assertThat(Kind.ofContentType(null)).isEmpty();
    }

    @Test
    void aJpegLosesItsExifAndCommentsButKeepsItsImage() {
        byte[] clean = PhotoImage.stripMetadata(Kind.JPEG, PhotoSamples.jpeg(true));

        assertThat(clean).isEqualTo(PhotoSamples.jpeg(false));
        assertThat(contains(clean, "GPS")).isFalse();
    }

    @Test
    void aPngLosesItsTextAndExifChunks() {
        byte[] clean = PhotoImage.stripMetadata(Kind.PNG, PhotoSamples.png(true));

        assertThat(clean).isEqualTo(PhotoSamples.png(false));
    }

    @Test
    void aWebpLosesItsExifAndXmpAndItsHeaderStopsAnnouncingThem() {
        byte[] clean = PhotoImage.stripMetadata(Kind.WEBP, PhotoSamples.webp(true));

        assertThat(clean).isEqualTo(PhotoSamples.webp(false));
        int riffSize = (clean[4] & 0xFF) | ((clean[5] & 0xFF) << 8) | ((clean[6] & 0xFF) << 16) | ((clean[7] & 0xFF) << 24);
        assertThat(riffSize).isEqualTo(clean.length - 8);
    }

    @Test
    void aCutImageIsRefused() {
        byte[] jpeg = PhotoSamples.jpeg(true);
        assertThatThrownBy(() -> PhotoImage.stripMetadata(Kind.JPEG, Arrays.copyOf(jpeg, 8))).isInstanceOf(InvalidImageException.class);
        byte[] png = PhotoSamples.png(false);
        assertThatThrownBy(() -> PhotoImage.stripMetadata(Kind.PNG, Arrays.copyOf(png, png.length - 6)))
                .isInstanceOf(InvalidImageException.class);
    }

    private static boolean contains(byte[] haystack, String needle) {
        return new String(haystack, StandardCharsets.ISO_8859_1).contains(needle);
    }
}
