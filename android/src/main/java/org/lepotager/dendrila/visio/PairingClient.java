package org.lepotager.dendrila.visio;

import org.json.JSONObject;
import javax.net.ssl.HttpsURLConnection;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** Exchanges only a temporary pairing code over strict HTTPS. No redirects or secret logging. */
final class PairingClient {
    static JSONObject redeem(String base,String rawCode,String label) throws Exception {
        String code=rawCode.trim().replace("-","").replace(" ","").toUpperCase(java.util.Locale.ROOT);
        if(!code.matches("[A-F0-9]{16}"))throw new IllegalArgumentException("Saisissez le code de synchronisation à 16 caractères.");
        String canonical=InstanceUrl.normalize(base);
        if(!canonical.equals(base))throw new IllegalArgumentException("Adresse HTTPS non valide.");
        if(label.isEmpty()||label.getBytes(StandardCharsets.UTF_8).length>80)throw new IllegalArgumentException("Choisissez un nom d’appareil court.");
        URI origin=URI.create(base), endpoint=origin.resolve("api");
        if(!InstanceUrl.inside(base,endpoint.toString()))throw new IllegalArgumentException("Adresse d’API non valide.");
        HttpsURLConnection c=(HttpsURLConnection)endpoint.toURL().openConnection();
        byte[] body=new JSONObject().put("action","pairRedeem").put("code",code).put("label",label).toString().getBytes(StandardCharsets.UTF_8);
        try {
            c.setInstanceFollowRedirects(false);c.setConnectTimeout(10000);c.setReadTimeout(10000);c.setUseCaches(false);
            c.setRequestMethod("POST");c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json");c.setRequestProperty("Accept","application/json");
            c.setRequestProperty("Origin",InstanceUrl.origin(origin));c.setRequestProperty("Cache-Control","no-store");
            c.setFixedLengthStreamingMode(body.length);
            try(OutputStream out=c.getOutputStream()){out.write(body);}
            int status=c.getResponseCode();
            if(status==403)throw new IllegalArgumentException("Code refusé : vérifiez l’adresse, la validité du code et l’absence de réutilisation.");
            if(status==429)throw new IllegalArgumentException("Trop de tentatives. Réessayez dans quelques minutes.");
            if(status==409)throw new IllegalArgumentException("Limite d’appareils atteinte. Révoquez un appareil sur le site.");
            if(status==401||status==404||status==400)throw new IllegalArgumentException("Instance non compatible ou code invalide. Vérifiez sa mise à jour.");
            if(status!=200)throw new IllegalArgumentException("Association impossible (HTTP "+status+").");
            ByteArrayOutputStream result=new ByteArrayOutputStream();
            try(InputStream in=c.getInputStream()){
                byte[] buf=new byte[2048];int n;
                while((n=in.read(buf))!=-1){if(result.size()+n>16384)throw new IllegalArgumentException("Réponse d’association invalide.");result.write(buf,0,n);}
            }
            JSONObject data=new JSONObject(new String(result.toByteArray(),StandardCharsets.UTF_8));
            if(!data.optString("deviceToken").matches("[a-f0-9]{64}")||!data.optString("deviceId").matches("[a-f0-9]{32}"))throw new IllegalArgumentException("Réponse d’association invalide.");
            return data;
        } finally {Arrays.fill(body,(byte)0);c.disconnect();}
    }
}
