package org.lepotager.dendrila.visio;

import java.net.URI;
import java.util.Locale;

final class InstanceUrl {
    static String normalize(String raw) {
        String s = raw.trim();
        if (!s.contains("://")) s = "https://" + s;
        URI u = URI.create(s);
        if (!"https".equalsIgnoreCase(u.getScheme()) || u.getHost() == null || u.getUserInfo() != null || u.getRawQuery() != null || u.getRawFragment() != null || u.getPort() == 0 || u.getPort() > 65535) throw new IllegalArgumentException("Adresse HTTPS requise, sans paramètres ni identifiants.");
        String path = u.getRawPath();
        if (path == null || path.isEmpty()) path = "/";
        if (!path.matches("/[A-Za-z0-9._~/-]*") || path.contains("//")) throw new IllegalArgumentException("Chemin de serveur non valide.");
        for (String part : path.split("/")) if (part.equals(".") || part.equals("..")) throw new IllegalArgumentException("Chemin de serveur non valide.");
        if (!path.endsWith("/")) path += "/";
        return origin(u) + path;
    }
    static String origin(URI u) {
        if (u.getHost() == null || u.getUserInfo() != null || !"https".equalsIgnoreCase(u.getScheme())) return "";
        int p = u.getPort();
        return "https://" + u.getHost().toLowerCase(Locale.ROOT) + (p == -1 || p == 443 ? "" : ":" + p);
    }
    static boolean sameOrigin(String a, String b) {
        try { String x = origin(URI.create(a)); return !x.isEmpty() && x.equals(origin(URI.create(b))); } catch (Exception e) {return false;}
    }
    static boolean inside(String base, String url) {
        try { URI b = URI.create(base), u = URI.create(url); String path=u.getRawPath(); return sameOrigin(base,url) && path != null && path.startsWith(b.getRawPath()) && !path.contains("\\") && !path.toLowerCase(Locale.ROOT).matches(".*%(2e|2f|5c).*") && u.normalize().getRawPath().equals(path); }
        catch (Exception e) { return false; }
    }
    static boolean lobby(String base, String url) {
        try { URI b = URI.create(base), u = URI.create(url); String p = b.getRawPath(); return sameOrigin(base,url) && u.getRawFragment()==null && u.getRawQuery()==null && (p.equals(u.getRawPath()) || (p+"index.html").equals(u.getRawPath())); } catch (Exception e) { return false; }
    }
}
