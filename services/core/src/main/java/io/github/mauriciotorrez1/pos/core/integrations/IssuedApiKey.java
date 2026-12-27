package io.github.mauriciotorrez1.pos.core.integrations;

/**
 * The answer to creating an API key.
 *
 * @param key      the key as listed
 * @param secret   the whole key, shown only now; {@code null} when the request was a repetition of one already served
 * @param replayed whether the key already existed for that id
 */
public record IssuedApiKey(ApiKeyView key, String secret, boolean replayed) {
}
