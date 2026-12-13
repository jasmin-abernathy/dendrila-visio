package org.lepotager.dendrila.visio;
import java.util.Arrays;
import java.nio.charset.StandardCharsets;
public final class Smoke {
    static void check(boolean cond) { if (!cond) throw new AssertionError(); }
    public static void main(String[] args) throws Exception {
        String base=InstanceUrl.normalize("VISIO.example.org/visio");
        check(base.equals("https://visio.example.org/visio/"));
        check(InstanceUrl.sameOrigin(base,"https://VISIO.example.org:443/visio/#join=42"));
        check(!InstanceUrl.sameOrigin(base,"https://visio.example.org.evil.test/"));
        check(!InstanceUrl.sameOrigin(base,"http://visio.example.org/"));
        check(!InstanceUrl.sameOrigin(base,"https://visio.example.org:444/"));
        check(!InstanceUrl.inside(base,"https://visio.example.org/other/"));
        check(InstanceUrl.lobby(base,base+"index.html"));
        check(!InstanceUrl.lobby(base,base+"#join=key"));
        check(!InstanceUrl.lobby(base,base+"?reset=x"));
        for(String u:new String[]{"http://example.org","https://user:pass@example.org","file:///a","https://example.org/../","https://example.org/?key=x","https://example.org/#join=x","https://example.org/%2e%2e/"}) {
            boolean rejected=false;try{InstanceUrl.normalize(u);}catch(IllegalArgumentException e){rejected=true;}check(rejected);
        }
        byte[] salt=VaultCrypto.random(16), clear="profil privé".getBytes(StandardCharsets.UTF_8);
        byte[] key=VaultCrypto.derive("very-long test password".toCharArray(),salt);
        byte[] sealed=VaultCrypto.seal(key,clear);
        check(Arrays.equals(clear,VaultCrypto.open(key,sealed)));
        check(!Arrays.equals(sealed,VaultCrypto.seal(key,clear)));
        byte[] wrong=VaultCrypto.derive("wrong test password".toCharArray(),salt);
        boolean rejected=false;try{VaultCrypto.open(wrong,sealed);}catch(Exception e){rejected=true;}check(rejected);
        sealed[sealed.length-1]^=1;rejected=false;try{VaultCrypto.open(key,sealed);}catch(Exception e){rejected=true;}check(rejected);
        System.out.println("URL isolation and encrypted vault tests passed.");
    }
}
