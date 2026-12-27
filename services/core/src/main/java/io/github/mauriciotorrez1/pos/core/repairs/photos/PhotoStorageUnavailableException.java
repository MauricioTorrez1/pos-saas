package io.github.mauriciotorrez1.pos.core.repairs.photos;

/** The storage of the photos is not configured or did not answer; the register keeps the photo and tries later. */
final class PhotoStorageUnavailableException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    PhotoStorageUnavailableException(String message) {
        super(message);
    }
}
