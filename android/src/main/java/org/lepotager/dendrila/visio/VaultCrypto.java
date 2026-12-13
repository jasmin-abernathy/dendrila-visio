package org.lepotager.dendrila.visio;

import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

final class VaultCrypto {
    static final int SALT_LENGTH = 16;
    static final int IV_LENGTH = 12;
    private static final int ITERATIONS = 600_000;
    private static final SecureRandom RANDOM = new SecureRandom();
    static byte[] random(int len) { byte[] v = new byte[len]; RANDOM.nextBytes(v); return v; }
    static byte[] derive(char[] password, byte[] salt) throws GeneralSecurityException {
        PBEKeySpec spec = new PBEKeySpec(password, salt, ITERATIONS, 256);
        try { return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded(); }
        finally { spec.clearPassword(); }
    }
    static byte[] seal(byte[] key, byte[] input) throws GeneralSecurityException {
        byte[] nonce = random(IV_LENGTH);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        byte[] out = cipher.doFinal(input);
        byte[] result = Arrays.copyOf(nonce, nonce.length + out.length);
        System.arraycopy(out, 0, result, nonce.length, out.length);
        return result;
    }
    static byte[] open(byte[] key, byte[] sealed) throws GeneralSecurityException {
        if (sealed.length < IV_LENGTH + 16) throw new GeneralSecurityException("Invalid vault");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, Arrays.copyOf(sealed, IV_LENGTH)));
        return cipher.doFinal(sealed, IV_LENGTH, sealed.length - IV_LENGTH);
    }
}
