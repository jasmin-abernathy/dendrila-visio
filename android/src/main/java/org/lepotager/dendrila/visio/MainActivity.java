package org.lepotager.dendrila.visio;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;
import org.json.*;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.*;

public final class MainActivity extends Activity {
    private static final int GREEN=0xff205b47, INK=0xff20312b, PAPER=0xfff3f6f1, MUTED=0xff4b6257;
    private static final int MEDIA_REQUEST=70, SAVE_REQUEST=71;
    private static final String VAULT="encrypted-vault-v1", SALT="salt-v1";
    private final Handler handler=new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;
    private byte[] key;
    private JSONArray profiles=new JSONArray();
    private JSONObject selected;
    private LinearLayout root, content;
    private WebView web;
    private PermissionRequest pendingPermission;
    private long backgroundAt;
    private boolean busy, pairing;
    private BlobDownload download;
    private AlertDialog activeDialog;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setStatusBarColor(GREEN);
        getWindow().setNavigationBarColor(INK);
        prefs=getSharedPreferences("dendrila-vault",MODE_PRIVATE);
        CookieManager.getInstance().setAcceptCookie(true);
        showUnlock();
    }
    private int dp(float n) {return Math.round(n*getResources().getDisplayMetrics().density);}
    private GradientDrawable shape(int color,int border,int radius) {
        GradientDrawable d=new GradientDrawable(); d.setColor(color); d.setCornerRadius(dp(radius)); if(border!=0)d.setStroke(dp(1),border);return d;
    }
    private void page(String title,String subtitle) {
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setBackgroundColor(PAPER);
        LinearLayout top=new LinearLayout(this);top.setOrientation(LinearLayout.VERTICAL);top.setPadding(dp(20),dp(18),dp(20),dp(16));top.setBackgroundColor(GREEN);
        TextView brand=text("Dendrila Visio",24,Color.WHITE,true);top.addView(brand);
        
        root.addView(top);
        ScrollView sc=new ScrollView(this);sc.setFillViewport(true);
        content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(dp(20),dp(24),dp(20),dp(24));sc.addView(content);
        root.addView(sc,new LinearLayout.LayoutParams(-1,0,1));setContentView(root);
        content.addView(text(title,25,INK,true));
        if(!subtitle.isEmpty()) {TextView sub=text(subtitle,15,MUTED,false);sub.setPadding(0,dp(8),0,dp(18));content.addView(sub);}
    }
    private TextView text(String s,int size,int color,boolean bold) {TextView t=new TextView(this);t.setText(s);t.setTextSize(size);t.setTextColor(color);if(bold)t.setTypeface(Typeface.DEFAULT,Typeface.BOLD);return t;}
    private Button button(String label,boolean primary,Runnable run) {
        Button b=new Button(this);b.setText(label);b.setAllCaps(false);b.setTextSize(15);b.setTextColor(primary?Color.WHITE:GREEN);b.setMinHeight(dp(48));b.setPadding(dp(12),dp(8),dp(12),dp(8));
        b.setBackground(shape(primary?GREEN:Color.WHITE,primary?0:0xffb8cbbd,11));b.setOnClickListener(v->run.run());return b;
    }
    private void add(LinearLayout parent,View v,int margin) {LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-1,-2);lp.topMargin=dp(margin);parent.addView(v,lp);}
    private EditText field(LinearLayout parent,String name,String hint,String value,int type) {
        add(parent,text(name,14,INK,true),12);
        EditText e=new EditText(this);e.setTextSize(16);e.setSingleLine(true);e.setInputType(type);e.setHint(hint);e.setText(value);e.setTextColor(INK);e.setHintTextColor(MUTED);e.setPadding(dp(12),dp(12),dp(12),dp(12));e.setBackground(shape(Color.WHITE,0xffb8cbbd,10));e.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);add(parent,e,5);return e;
    }
    private int plain(){return InputType.TYPE_CLASS_TEXT;}
    private int secret(){return InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD;}
    private void toast(String s){Toast.makeText(this,s,Toast.LENGTH_LONG).show();}
    private void showUnlock() {
        boolean first=!prefs.contains(VAULT);
        page(first?"Créer votre coffre":"Déverrouiller",first?"Choisissez un mot de passe unique pour ouvrir vos profils sur cet appareil. Il n’est envoyé à aucun serveur.":"Saisissez le mot de passe local pour retrouver vos instances.");
        EditText pw=field(content,"Mot de passe",first?"12 caractères minimum":"Mot de passe du coffre","",secret());
        EditText confirm=first?field(content,"Confirmer le mot de passe","","",secret()):null;
        TextView status=text("",14,0xffa52d2d,false);add(content,status,12);
        Button go=button(first?"Créer le coffre":"Déverrouiller",true,()->{});
        go.setOnClickListener(v->{
            if(busy)return;
            if(first&&(pw.length()<12||!pw.getText().toString().equals(confirm.getText().toString()))){status.setText("Saisissez au moins 12 caractères et vérifiez la confirmation.");return;}
            char[] password=new char[pw.length()];pw.getText().getChars(0,pw.length(),password,0);pw.setText("");if(confirm!=null)confirm.setText("");
            busy=true;go.setEnabled(false);status.setText("Déverrouillage…");
            new Thread(()->{
                byte[] derived=null;
                try{
                    byte[] salt=first?VaultCrypto.random(VaultCrypto.SALT_LENGTH):Base64.decode(prefs.getString(SALT,""),Base64.NO_WRAP);
                    if(salt.length!=VaultCrypto.SALT_LENGTH)throw new IllegalStateException();
                    derived=VaultCrypto.derive(password,salt);
                    JSONArray arr;
                    if(first){arr=new JSONArray();byte[] sealed=VaultCrypto.seal(derived,"[]".getBytes(StandardCharsets.UTF_8));if(!prefs.edit().putString(SALT,Base64.encodeToString(salt,Base64.NO_WRAP)).putString(VAULT,Base64.encodeToString(sealed,Base64.NO_WRAP)).commit())throw new IllegalStateException();}
                    else {byte[] clear=VaultCrypto.open(derived,Base64.decode(prefs.getString(VAULT,""),Base64.NO_WRAP));try{arr=new JSONArray(new String(clear,StandardCharsets.UTF_8));}finally{Arrays.fill(clear,(byte)0);}}
                    byte[] newKey=derived;derived=null;
                    runOnUiThread(()->{busy=false;if(isFinishing()||isDestroyed()){Arrays.fill(newKey,(byte)0);return;}key=newKey;profiles=arr;showProfiles();});
                }catch(Exception ignored){runOnUiThread(()->{busy=false;status.setText(first?"Création du coffre impossible.":"Mot de passe incorrect ou coffre illisible.");go.setEnabled(true);});}
                finally{Arrays.fill(password,'\0');if(derived!=null)Arrays.fill(derived,(byte)0);}
            },"vault-unlock").start();
        });
        add(content,go,12);
        if(!first)add(content,button("Mot de passe oublié ?",false,()->new AlertDialog.Builder(this).setTitle("Réinitialiser le coffre ?").setMessage("Le mot de passe ne peut pas être récupéré. Cette action efface définitivement les profils et codes enregistrés sur cet appareil. Les enregistrements locaux de l’application seront également effacés. Les instances distantes ne sont pas modifiées.").setNegativeButton("Annuler",null).setPositiveButton("Effacer", (d,w)->{if(busy)return;if(prefs.edit().clear().commit()){WebStorage.getInstance().deleteAllData();showUnlock();}else toast("Impossible d’effacer le coffre.");}).show()),12);
        add(content,text("Les profils sont chiffrés sur cet appareil. Sans ce mot de passe, vous devrez les reconfigurer.",13,MUTED,false),24);
    }
    private boolean save(JSONArray updated){
        try{byte[] clear=updated.toString().getBytes(StandardCharsets.UTF_8);byte[] sealed;try{sealed=VaultCrypto.seal(key,clear);}finally{Arrays.fill(clear,(byte)0);}if(!prefs.edit().putString(VAULT,Base64.encodeToString(sealed,Base64.NO_WRAP)).commit())throw new IllegalStateException();profiles=updated;return true;}catch(Exception e){toast("Impossible d’enregistrer les modifications.");return false;}
    }
    private void showProfiles(){
        if(key==null){showUnlock();return;}
        page("Mes instances",profiles.length()==0?"Ajoutez l’adresse de votre instance Dendrila Visio pour commencer.":"Choisissez une instance pour créer ou rejoindre une réunion.");
        for(int i=0;i<profiles.length();i++){
            final int index=i;JSONObject p=profiles.optJSONObject(i);if(p==null)continue;
            LinearLayout card=new LinearLayout(this);card.setOrientation(LinearLayout.VERTICAL);card.setPadding(dp(14),dp(14),dp(14),dp(14));card.setBackground(shape(Color.WHITE,0xffcbd9ce,14));
            card.addView(text(p.optString("label"),19,INK,true));
            TextView url=text(p.optString("base"),13,MUTED,false);url.setTextIsSelectable(true);add(card,url,4);
            if(!p.optString("nick").isEmpty())add(card,text(p.optString("nick"),14,MUTED,false),5);
            if(!p.optString("deviceToken").isEmpty())add(card,text("Appareil associé",14,GREEN,true),5);
            add(card,button("Ouvrir l’instance",true,()->open(p,p.optString("base"))),14);
            LinearLayout actions=new LinearLayout(this);actions.setOrientation(LinearLayout.HORIZONTAL);
            Button edit=button("Modifier",false,()->edit(index));Button remove=button("Supprimer",false,()->new AlertDialog.Builder(this).setTitle("Supprimer ce profil ?").setMessage("Les accès enregistrés uniquement sur ce téléphone seront effacés.").setNegativeButton("Annuler",null).setPositiveButton("Supprimer",(d,w)->{JSONArray a=new JSONArray();for(int j=0;j<profiles.length();j++)if(j!=index)a.put(profiles.optJSONObject(j));if(save(a))showProfiles();}).show());
            actions.addView(edit,new LinearLayout.LayoutParams(0,-2,1));LinearLayout.LayoutParams rlp=new LinearLayout.LayoutParams(0,-2,1);rlp.leftMargin=dp(8);actions.addView(remove,rlp);add(card,actions,8);add(content,card,12);
        }
        add(content,button("+ Ajouter une instance",true,()->edit(-1)),16);
        if(profiles.length()>0)add(content,button("Ouvrir une invitation",false,this::invite),10);
        add(content,button("Verrouiller",false,this::lock),10);
        String installedVersion="";try{installedVersion=getPackageManager().getPackageInfo(getPackageName(),0).versionName;}catch(Exception ignored){}
        add(content,text("Dendrila Visio · Android "+installedVersion,12,MUTED,false),22);
    }
    private void edit(int index){
        JSONObject p=index<0?new JSONObject():profiles.optJSONObject(index);
        page(index<0?"Ajouter une instance":"Modifier l’instance","Associez l’application avec un code temporaire généré sur le site, ou utilisez les accès organisateur classiques.");
        final LinearLayout editor=root;
        EditText label=field(content,"Nom de l’instance","Mon association",p.optString("label"),plain());
        EditText url=field(content,"Adresse HTTPS","https://visio.exemple.fr/",p.optString("base"),InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        EditText nick=field(content,"Prénom ou pseudonyme","Votre nom dans la réunion",p.optString("nick"),plain());
        boolean wasPaired=p.optString("deviceToken").matches("[a-f0-9]{64}");
        if(wasPaired)add(content,text("Cette instance est déjà associée. Un nouveau code remplacera l’autorisation locale.",14,GREEN,true),12);
        EditText pairCode=field(content,"Code de synchronisation","XXXX-XXXX-XXXX-XXXX","",secret());
        EditText deviceName=field(content,"Nom de cet appareil","Android","Android",plain());
        TextView error=text("",14,0xffa52d2d,false);add(content,error,12);
        TextView diagnostic=text("",14,MUTED,false);add(content,diagnostic,6);
        Button associate=button("Associer et enregistrer",true,()->{});
        associate.setOnClickListener(v->{
            if(pairing)return;
            final JSONObject item;final String code,device;
            try{
                String base=InstanceUrl.normalize(url.getText().toString()),n=label.getText().toString().trim();
                if(n.isEmpty())throw new IllegalArgumentException("Donnez un nom à l’instance.");
                code=pairCode.getText().toString();device=deviceName.getText().toString().trim();
                if(!code.trim().replace("-","").replace(" ","").matches("(?i)[a-f0-9]{16}"))throw new IllegalArgumentException("Saisissez le code de synchronisation à 16 caractères.");
                if(device.isEmpty()||device.getBytes(StandardCharsets.UTF_8).length>80)throw new IllegalArgumentException("Choisissez un nom d’appareil court.");
                item=new JSONObject().put("label",n).put("base",base).put("nick",nick.getText().toString().trim()).put("user","").put("pass","");
            }catch(Exception e){error.setText(e instanceof IllegalArgumentException?e.getMessage():"Champs non valides.");return;}
            pairing=true;associate.setEnabled(false);error.setText("");diagnostic.setText("Association HTTPS en cours…");
            new Thread(()->{
                JSONObject result=null;String failure="";
                try{result=PairingClient.redeem(item.optString("base"),code,device);}
                catch(IllegalArgumentException e){failure=e.getMessage();}
                catch(Exception e){failure="Connexion HTTPS impossible. Vérifiez le réseau et l’adresse.";}
                final JSONObject received=result;final String message=failure;
                runOnUiThread(()->{
                    pairing=false;
                    if(isDestroyed()||key==null||root!=editor)return;
                    associate.setEnabled(true);
                    if(received==null){diagnostic.setText("");error.setText(message);return;}
                    try{
                        item.put("deviceToken",received.getString("deviceToken"));item.put("deviceId",received.getString("deviceId"));
                        if(saveProfile(index,item)){pairCode.setText("");toast("Appareil associé. Vous pouvez ouvrir l’instance.");showProfiles();}
                        else error.setText("Le serveur a associé l’appareil, mais l’enregistrement local a échoué. Révoquez-le depuis le site avant de réessayer.");
                    }catch(Exception e){error.setText("Association reçue mais enregistrement impossible. Révoquez l’appareil sur le site.");}
                });
            },"instance-pairing").start();
        });
        add(content,associate,8);
        add(content,text("Connexion classique (facultative, pour les anciennes instances)",14,MUTED,true),22);
        EditText user=field(content,"Identifiant organisateur","adresse@exemple.fr",p.optString("user"),InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        EditText pass=field(content,"Code organisateur","Code de cette instance",p.optString("pass"),secret());
        CheckBox reveal=new CheckBox(this);reveal.setText("Afficher le code organisateur");reveal.setOnCheckedChangeListener((b,checked)->{pass.setTransformationMethod(checked?null:android.text.method.PasswordTransformationMethod.getInstance());pass.setSelection(pass.length());});add(content,reveal,3);
        CheckBox forget=new CheckBox(this);forget.setText("Retirer l’association de ce téléphone");if(wasPaired)add(content,forget,6);
        add(content,button("Tester l’adresse",false,()->{
            if(pairing)return;
            try{String base=InstanceUrl.normalize(url.getText().toString());diagnoseAddress(base,diagnostic);}
            catch(IllegalArgumentException ex){diagnostic.setText("Indiquez une adresse HTTPS valide.");}
        }),8);
        add(content,button("Enregistrer sans nouveau code",false,()->{
            if(pairing)return;
            if(pairCode.length()>0){error.setText("Utilisez « Associer et enregistrer » pour valider le code de synchronisation.");return;}
            try{
                String base=InstanceUrl.normalize(url.getText().toString());String n=label.getText().toString().trim();if(n.isEmpty())throw new IllegalArgumentException("Donnez un nom à l’instance.");
                JSONObject item=new JSONObject();item.put("label",n);item.put("base",base);item.put("nick",nick.getText().toString().trim());item.put("user",user.getText().toString().trim());item.put("pass",pass.getText().toString());
                if(wasPaired&&base.equals(p.optString("base"))&&!forget.isChecked()){
                    item.put("deviceToken",p.optString("deviceToken"));item.put("deviceId",p.optString("deviceId"));item.put("user","");item.put("pass","");
                }
                if(saveProfile(index,item)){pass.setText("");showProfiles();}
            }catch(Exception e){error.setText(e instanceof IllegalArgumentException&&e.getMessage()!=null?e.getMessage():"Adresse HTTPS ou champs non valides.");}
        }),8);
        add(content,button("Annuler",false,()->{if(!pairing)showProfiles();}),10);
    }
    private boolean saveProfile(int index,JSONObject item){
        JSONArray updated=new JSONArray();for(int j=0;j<profiles.length();j++)updated.put(j==index?item:profiles.optJSONObject(j));if(index<0)updated.put(item);
        return save(updated);
    }
    private void invite(){
        LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setPadding(dp(20),dp(6),dp(20),dp(10));
        EditText e=field(panel,"Lien reçu","https://…","",InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        AlertDialog d=new AlertDialog.Builder(this).setTitle("Ouvrir une invitation").setView(panel).setNegativeButton("Annuler",null).setPositiveButton("Ouvrir",null).create();
        d.setOnShowListener(v->d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(w->{String u=e.getText().toString().trim();JSONObject match=null;for(int i=0;i<profiles.length();i++){JSONObject p=profiles.optJSONObject(i);if(p!=null&&InstanceUrl.inside(p.optString("base"),u)&&(match==null||p.optString("base").length()>match.optString("base").length()))match=p;}if(match==null){e.setError("Le lien doit appartenir à une instance enregistrée.");return;}d.dismiss();open(match,u);}));
        activeDialog=d;d.show();
    }
    private void lock(){closeWeb();if(activeDialog!=null)activeDialog.dismiss();if(key!=null)Arrays.fill(key,(byte)0);key=null;profiles=new JSONArray();selected=null;showUnlock();}
    private void open(JSONObject p,String url){
        closeWeb();selected=p;final String base=p.optString("base");
        if(!InstanceUrl.inside(base,url)){toast("Adresse non autorisée.");showProfiles();return;}
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setBackgroundColor(PAPER);
        LinearLayout toolbar=new LinearLayout(this);toolbar.setOrientation(LinearLayout.HORIZONTAL);toolbar.setPadding(dp(8),dp(8),dp(8),dp(8));toolbar.setBackgroundColor(GREEN);
        Button back=button("Instances",false,()->confirmExit(false));toolbar.addView(back,new LinearLayout.LayoutParams(0,-2,1));
        Button access=button("Mes accès",false,this::fill);LinearLayout.LayoutParams mid=new LinearLayout.LayoutParams(0,-2,1);mid.leftMargin=dp(7);toolbar.addView(access,mid);
        Button lockButton=button("Verrouiller",false,()->confirmExit(true));LinearLayout.LayoutParams end=new LinearLayout.LayoutParams(0,-2,1);end.leftMargin=dp(7);toolbar.addView(lockButton,end);
        root.addView(toolbar);
        TextView address=text(p.optString("label")+" · "+URI.create(base).getHost(),12,INK,true);address.setSingleLine(true);address.setPadding(dp(12),dp(5),dp(12),dp(5));root.addView(address);
        ProgressBar progress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);root.addView(progress,new LinearLayout.LayoutParams(-1,dp(3)));
        LinearLayout errorPanel=new LinearLayout(this);errorPanel.setOrientation(LinearLayout.VERTICAL);errorPanel.setPadding(dp(20),dp(20),dp(20),dp(20));ScrollView errorScroll=new ScrollView(this);errorScroll.setFillViewport(true);errorScroll.setVisibility(View.GONE);errorScroll.addView(errorPanel);
        errorPanel.addView(text("Impossible de charger l’instance",22,INK,true));
        TextView errorMessage=text("",15,INK,false);add(errorPanel,errorMessage,12);
        TextView diagnosis=text("",14,MUTED,false);add(errorPanel,diagnosis,8);
        add(errorPanel,button("Réessayer",true,()->open(p,url)),12);
        add(errorPanel,button("Tester la connexion Android",false,()->diagnoseAddress(base,diagnosis)),8);
        add(errorPanel,button("Ouvrir dans le navigateur",false,()->{try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));}catch(Exception ex){toast("Aucun navigateur disponible.");}}),8);
        add(errorPanel,text("Les codes restent enregistrés dans le coffre. Ils ne sont pas transmis au navigateur externe.",13,MUTED,false),12);
        root.addView(errorScroll,new LinearLayout.LayoutParams(-1,0,1));
        web=new WebView(this);web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);web.setKeepScreenOn(true);
        WebSettings settings=web.getSettings();settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);settings.setAllowFileAccessFromFileURLs(false);settings.setAllowUniversalAccessFromFileURLs(false);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);settings.setSaveFormData(false);settings.setSupportMultipleWindows(false);settings.setJavaScriptCanOpenWindowsAutomatically(false);settings.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient(){
            private boolean initialFill=InstanceUrl.lobby(base,url), failed=false;
            private void failPage(WebView view,String message){if(view!=web||failed)return;failed=true;view.stopLoading();view.setVisibility(View.GONE);progress.setVisibility(View.GONE);access.setEnabled(false);errorMessage.setText(message);errorScroll.setVisibility(View.VISIBLE);}
            @Override public void onPageFinished(WebView view,String pageUrl){if(!failed&&initialFill&&view==web&&InstanceUrl.lobby(base,pageUrl)){initialFill=false;fill(false);}}
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
                if(!request.isForMainFrame())return false;String u=request.getUrl().toString();if(InstanceUrl.inside(base,u))return false;
                if(request.hasGesture())external(u);else toast("Redirection hors de l’instance bloquée.");return true;
            }
            @Override public void onPageStarted(WebView view,String u,android.graphics.Bitmap icon){if(!failed&&!u.startsWith("chrome-error://")&&!InstanceUrl.inside(base,u)){failPage(view,"Navigation hors de l’adresse HTTPS enregistrée bloquée. Vérifiez l’adresse et les redirections de votre serveur.");}}
            @Override public void onReceivedSslError(WebView view,SslErrorHandler ssl,SslError error){ssl.cancel();failPage(view,"Connexion refusée : certificat HTTPS non valide. Aucun contournement n’est autorisé.");}
            @Override public void onReceivedError(WebView view,WebResourceRequest req,WebResourceError e){
                String path=req.getUrl().getPath();boolean essential=path!=null&&(path.endsWith("/app.js")||path.endsWith("/style.css"));
                if(req.isForMainFrame()||(essential&&InstanceUrl.inside(base,req.getUrl().toString()))){
                    if(e.getErrorCode()==WebViewClient.ERROR_HOST_LOOKUP)failPage(view,"Android ne parvient pas à résoudre "+URI.create(base).getHost()+" (erreur DNS / ERR_NAME_NOT_RESOLVED). Vérifiez le réseau, le DNS privé ou un éventuel VPN, puis réessayez.");
                    else failPage(view,"Le serveur ou un fichier indispensable est inaccessible (erreur "+e.getErrorCode()+"). Vérifiez votre connexion et réessayez.");
                }
            }
            @Override public void onReceivedHttpError(WebView view,WebResourceRequest req,WebResourceResponse response){if(req.isForMainFrame())failPage(view,"Le serveur a répondu HTTP "+response.getStatusCode()+". Vérifiez l’adresse et l’état de l’instance.");}
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onProgressChanged(WebView v,int newProgress){progress.setProgress(newProgress);progress.setVisibility(errorScroll.getVisibility()==View.VISIBLE?View.GONE:(newProgress<100?View.VISIBLE:View.GONE));}
            @Override public void onPermissionRequest(PermissionRequest request){runOnUiThread(()->askMedia(request,base));}
            @Override public void onPermissionRequestCanceled(PermissionRequest req){if(pendingPermission==req)pendingPermission=null;}
            @Override public boolean onJsAlert(WebView view,String url,String message,JsResult result){new AlertDialog.Builder(MainActivity.this).setTitle("Dendrila Visio").setMessage(message).setPositiveButton("OK",(a,b)->result.confirm()).setOnCancelListener(a->result.cancel()).show();return true;}
        });
        web.setDownloadListener((u,agent,cd,mime,len)->startDownload(u,mime,cd));
        root.addView(web,new LinearLayout.LayoutParams(-1,0,1));setContentView(root);web.loadUrl(url);
    }
    private void diagnoseAddress(String base,TextView result){
        result.setText("Vérification du DNS Android et de la connexion HTTPS…");
        new Thread(()->{
            String message;
            java.net.HttpURLConnection connection=null;
            try{
                java.net.InetAddress[] addresses=java.net.InetAddress.getAllByName(URI.create(base).getHost());
                if(addresses.length==0)throw new java.net.UnknownHostException();
                connection=(java.net.HttpURLConnection)new java.net.URL(base).openConnection();
                connection.setConnectTimeout(7000);connection.setReadTimeout(7000);connection.setInstanceFollowRedirects(false);connection.setUseCaches(false);
                connection.setRequestMethod("GET");
                int code=connection.getResponseCode();
                if(code==200)message="DNS Android : OK · HTTPS : OK. Réessayez dans l’application.";
                else if(code>=300&&code<400)message="DNS Android : OK · le serveur renvoie une redirection (HTTP "+code+"). Vérifiez l’adresse finale HTTPS.";
                else message="DNS Android : OK · serveur HTTP "+code+". Vérifiez l’instance.";
            }catch(java.net.UnknownHostException e){message="DNS Android : échec. Vérifiez l’adresse, essayez un autre réseau et contrôlez le DNS privé ou le VPN.";
            }catch(javax.net.ssl.SSLException e){message="DNS Android résolu, mais le certificat HTTPS n’est pas accepté.";
            }catch(Exception e){message="La connexion HTTPS a échoué. Vérifiez le réseau ou le serveur.";
            }finally{if(connection!=null)connection.disconnect();}
            String feedback=message;runOnUiThread(()->{if(!isDestroyed())result.setText(feedback);});
        },"instance-diagnostic").start();
    }
    private void fill(){fill(true);}
    private void fill(boolean feedback){
        if(web==null||selected==null)return;String base=selected.optString("base");String current=web.getUrl();
        if(current==null||!InstanceUrl.lobby(base,current)){if(feedback)toast("Les accès ne sont remplis que sur l’accueil de cette instance, sans lien d’invitation.");return;}
        URI u=URI.create(base);String origin=InstanceUrl.origin(u),path=u.getPath();
        String guard="if(location.origin!=="+JSONObject.quote(origin)+"||!(location.pathname==="+JSONObject.quote(path)+"||location.pathname==="+JSONObject.quote(path+"index.html")+")||location.search||location.hash)return false;const n=document.getElementById('name'),i=document.getElementById('identifier'),p=document.getElementById('password'),l=document.getElementById('lobby');if(!n||!i||!p||!l||l.hidden)return false;";
        String nick=JSONObject.quote(selected.optString("nick"));
        String token=selected.optString("deviceToken");boolean paired=token.matches("[a-f0-9]{64}");
        String js;
        if(paired)js="(()=>{"+guard+"if(!n.value)n.value="+nick+";return typeof window.dendrilaPairDevice==='function'&&window.dendrilaPairDevice("+JSONObject.quote(token)+");})()";
        else js="(()=>{"+guard+"if(p.type!=='password')return false;"+(feedback?"":"if(i.value||p.value)return true;")+"if(!n.value)n.value="+nick+";i.value="+JSONObject.quote(selected.optString("user"))+";p.value="+JSONObject.quote(selected.optString("pass"))+";return i.value==="+JSONObject.quote(selected.optString("user"))+"&&p.value==="+JSONObject.quote(selected.optString("pass"))+";})()";
        web.evaluateJavascript(js,r->{if(paired&&!"true".equals(r))toast("L’instance ne prend pas en charge l’association. Vérifiez sa mise à jour.");else if(feedback)toast("true".equals(r)?(paired?"Appareil associé. Vous pouvez créer votre réunion.":"Accès remplis. Vous pouvez créer votre réunion."):"Le formulaire organisateur est indisponible.");});
    }
    private void askMedia(PermissionRequest request,String base){
        if(web==null||pendingPermission!=null||!InstanceUrl.sameOrigin(base,request.getOrigin().toString())||!InstanceUrl.inside(base,web.getUrl()==null?"":web.getUrl())){request.deny();return;}
        List<String> androidPermissions=new ArrayList<>();boolean cam=false,mic=false;
        for(String resource:request.getResources()){
            if(PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)){mic=true;if(checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED)androidPermissions.add(Manifest.permission.RECORD_AUDIO);}
            else if(PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)){cam=true;if(checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED)androidPermissions.add(Manifest.permission.CAMERA);}
        }
        if(!cam&&!mic){request.deny();return;}pendingPermission=request;
        String what=cam&&mic?"la caméra et le microphone":cam?"la caméra":"le microphone";
        new AlertDialog.Builder(this).setTitle("Autoriser l’accès ?").setMessage(URI.create(base).getHost()+" demande "+what+".").setNegativeButton("Refuser",(d,w)->denyMedia(request)).setPositiveButton("Autoriser",(d,w)->{if(pendingPermission!=request)return;if(androidPermissions.isEmpty())grantMedia(request);else requestPermissions(androidPermissions.toArray(new String[0]),MEDIA_REQUEST);}).setOnCancelListener(d->denyMedia(request)).show();
    }
    private void denyMedia(PermissionRequest request){if(pendingPermission==request){pendingPermission=null;request.deny();}}
    private void grantMedia(PermissionRequest request){
        if(pendingPermission!=request)return;pendingPermission=null;
        if(web==null||selected==null||!InstanceUrl.sameOrigin(selected.optString("base"),request.getOrigin().toString())){request.deny();return;}
        List<String> allowed=new ArrayList<>();for(String r:request.getResources()){
            if(PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)&&checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED)allowed.add(r);
            if(PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)&&checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED)allowed.add(r);
        }
        if(allowed.isEmpty())request.deny();else request.grant(allowed.toArray(new String[0]));
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results){super.onRequestPermissionsResult(code,permissions,results);if(code==MEDIA_REQUEST&&pendingPermission!=null)grantMedia(pendingPermission);}
    private void external(String url){
        Uri uri=Uri.parse(url);String scheme=uri.getScheme();
        if(!"https".equalsIgnoreCase(scheme)&&!"mailto".equalsIgnoreCase(scheme)){toast("Lien externe non pris en charge.");return;}
        new AlertDialog.Builder(this).setTitle("Ouvrir hors de l’application ?").setMessage("mailto".equalsIgnoreCase(scheme)?"Ouvrir votre messagerie.":"Ouvrir "+uri.getHost()+" dans votre navigateur.").setNegativeButton("Annuler",null).setPositiveButton("Ouvrir",(d,w)->{try{startActivity(new Intent(Intent.ACTION_VIEW,uri));}catch(Exception e){toast("Aucune application compatible.");}}).show();
    }
    private void confirmExit(boolean locking){
        new AlertDialog.Builder(this).setTitle(locking?"Verrouiller l’application ?":"Revenir aux instances ?").setMessage("Toute réunion ouverte dans cette instance sera interrompue.").setNegativeButton("Annuler",null).setPositiveButton(locking?"Verrouiller":"Quitter",(d,w)->{if(locking)lock();else{closeWeb();showProfiles();}}).show();
    }
    private void closeWeb(){
        if(download!=null)download.finish(false);
        if(pendingPermission!=null){pendingPermission.deny();pendingPermission=null;}
        if(web!=null){WebView old=web;web=null;old.stopLoading();old.clearHistory();old.clearFormData();old.clearCache(true);old.removeAllViews();if(old.getParent() instanceof android.view.ViewGroup)((android.view.ViewGroup)old.getParent()).removeView(old);old.destroy();}
        // Keep origin-isolated IndexedDB so finalized local recordings survive normal exit and vault lock.
        // The fresh WebView has no previous sessionStorage; cookies and cache are still cleared.
        CookieManager.getInstance().removeAllCookies(null);selected=null;
    }
    private void startDownload(String url,String mime,String disposition){
        if(web==null||selected==null||download!=null||url==null||!url.startsWith("blob:")||!InstanceUrl.sameOrigin(selected.optString("base"),url.substring(5))){toast("Téléchargement non pris en charge.");return;}
        if(!InstanceUrl.inside(selected.optString("base"),web.getUrl()))return;
        download=new BlobDownload(web,url,mime,disposition);download.choose();
    }
    @Override protected void onActivityResult(int request,int result,Intent data){super.onActivityResult(request,result,data);if(request==SAVE_REQUEST&&download!=null){if(result==RESULT_OK&&data!=null&&data.getData()!=null)download.begin(data.getData());else download.finish(false);}}
    private final class BlobDownload {
        final WebView owner;final String url,mime,name,slot="__dv_"+UUID.randomUUID().toString().replace("-","");
        OutputStream out;int offset,size=-1,polls;boolean done;boolean reading;
        BlobDownload(WebView w,String u,String m,String cd){owner=w;url=u;String raw=m==null?"":m.split(";")[0];mime=raw.equals("text/calendar")?"text/calendar":raw.equals("video/mp4")?"video/mp4":raw.equals("video/webm")?"video/webm":"application/octet-stream";String guess=URLUtil.guessFileName(u,cd,mime);if(guess.contains("blob")||guess.equals("downloadfile")||!guess.matches("[A-Za-z0-9._ -]{1,100}"))guess="dendrila-visio-"+System.currentTimeMillis()+(mime.equals("text/calendar")?".ics":mime.equals("video/mp4")?".mp4":mime.equals("video/webm")?".webm":".bin");name=guess;}
        void choose(){Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).setType(mime).addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE,name);try{startActivityForResult(intent,SAVE_REQUEST);}catch(Exception e){finish(false);}}
        void begin(Uri destination){try{out=getContentResolver().openOutputStream(destination,"w");if(out==null)throw new IllegalStateException();eval("window."+slot+"={state:'loading'};fetch("+JSONObject.quote(url)+").then(r=>r.blob()).then(b=>{window."+slot+"={state:'ready',blob:b}}).catch(()=>{window."+slot+"={state:'error'}});",r->pollSize());}catch(Exception e){finish(false);}}
        void eval(String js,ValueCallback<String> callback){if(done||web!=owner||selected==null||!InstanceUrl.inside(selected.optString("base"),owner.getUrl())){finish(false);return;}owner.evaluateJavascript(js,r->{if(!done)callback.onReceiveValue(r);});}
        void later(Runnable r){if(++polls>300){finish(false);return;}handler.postDelayed(()->{if(!done)r.run();},100);}
        void pollSize(){eval("(()=>{let x=window."+slot+";return x?.state==='ready'?x.blob.size:x?.state==='error'?-2:-1})()",r->{try{int n=Integer.parseInt(r);if(n==-1){later(this::pollSize);return;}if(n<0||n>1_073_741_824){finish(false);return;}size=n;polls=0;next();}catch(Exception e){finish(false);}});}
        void next(){if(offset>=size){finish(true);return;}int end=Math.min(offset+196608,size);reading=true;eval("(()=>{let x=window."+slot+";if(!x||!x.blob)return false;x.chunk=null;let f=new FileReader();f.onload=()=>{x.chunk=String(f.result).split(',')[1]};f.onerror=()=>{x.chunk='ERROR'};f.readAsDataURL(x.blob.slice("+offset+","+end+"));return true})()",r->{if(!"true".equals(r)){finish(false);return;}polls=0;pollChunk(end);});}
        void pollChunk(int end){eval("window."+slot+"?.chunk??null",r->{if("null".equals(r)){later(()->pollChunk(end));return;}try{String chunk=(String)new JSONTokener(r).nextValue();byte[] bytes=Base64.decode(chunk,Base64.DEFAULT);if(bytes.length!=end-offset)throw new IllegalStateException();out.write(bytes);offset=end;reading=false;next();}catch(Exception e){finish(false);}});}
        void finish(boolean ok){if(done)return;done=true;if(out!=null){try{out.close();}catch(Exception ignored){ok=false;}}if(web==owner)owner.evaluateJavascript("delete window."+slot,null);if(download==this)download=null;toast(ok?"Fichier enregistré.":"Téléchargement annulé ou incomplet.");}
    }
    @Override public void onBackPressed(){if(pairing)return;if(web!=null)confirmExit(false);else if(key!=null)showProfiles();else super.onBackPressed();}
    @Override protected void onStop(){super.onStop();backgroundAt=SystemClock.elapsedRealtime();}
    @Override protected void onResume(){super.onResume();if(backgroundAt>0&&web==null&&key!=null&&SystemClock.elapsedRealtime()-backgroundAt>300000)lock();backgroundAt=0;}
    @Override protected void onDestroy(){closeWeb();if(key!=null)Arrays.fill(key,(byte)0);key=null;profiles=new JSONArray();super.onDestroy();}
}
