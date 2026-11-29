/**
 * Les outils WebMCP du site de documentation : chaque page DÉCLARE à l'agent du
 * navigateur deux outils en lecture seule — chercher dans la documentation, et
 * lire une page en Markdown.
 *
 * WebMCP (https://github.com/webmachinelearning/webmcp, groupe communautaire du
 * W3C, en essai dans Chrome) laisse une page inscrire des outils par
 * `document.modelContext.registerTool()` ; un agent intégré au navigateur les
 * découvre et les appelle dans l'onglet du lecteur. Le site est STATIQUE : les
 * deux outils ne font que des lectures du même site, sans serveur.
 *
 * Rien n'est réimplémenté : la recherche appelle `window.__nfSearch`, le moteur
 * de `@nodefony/documentation` que la page porte déjà (`SEARCH_ENGINE_JS`), sur
 * l'index que charge déjà la recherche du menu (`#nav-res[data-index]`).
 *
 * 🔴 **Le script ne doit JAMAIS se voir dans la page.** Un navigateur sans WebMCP
 * n'exécute qu'un test de présence ; un navigateur qui l'expose mais refuse une
 * inscription — permission retirée, champ qu'une version d'essai ne connaît pas
 * — ne produit ni exception, ni promesse rejetée, ni ligne dans la console. Un
 * outil en échec (index injoignable, réseau coupé) RÉPOND à l'agent par un texte
 * qui le dit : l'échec est le sien, jamais celui de la page.
 *
 * Le script est une CHAÎNE, injectée telle quelle : `webmcp-tools.test.mjs`
 * l'exécute sous cette forme, dans un faux document.
 *
 * @usage import { WEBMCP_TOOLS_JS } from "./lib/webmcp-tools.mjs"
 */

/** Nombre de pages rendues par défaut par `search_nodefony_docs`. */
export const SEARCH_DEFAULT_LIMIT = 8;

/** Taille maximale d'une page rendue par `read_nodefony_doc_page`, annoncée si atteinte. */
export const READ_MAX_CHARS = 60000;

/** Le `<script>` inline qui inscrit les deux outils, quand le navigateur sait le faire. */
export const WEBMCP_TOOLS_JS = `<script>
(function(){
  try{
    var mc=document.modelContext;
    if(!mc||typeof mc.registerTool!=="function"||typeof window.__nfSearch!=="function") return;
    var res=document.getElementById("nav-res");
    if(!res||!res.getAttribute("data-index")) return;
    var INDEX_URL=new URL(res.getAttribute("data-index"),location.href).href;
    var BASE=new URL(res.getAttribute("data-base")||"./",location.href).href;
    var docs=null;
    function index(){
      return docs=docs||fetch(INDEX_URL).then(function(r){
        if(!r.ok) throw new Error("HTTP "+r.status);
        return r.json();
      }).then(function(j){return j.docs;});
    }
    function text(t){return {content:[{type:"text",text:t}]};}
    // Une inscription refusée ne remonte JAMAIS à la page : ni exception
    // synchrone, ni promesse rejetée laissée sans réponse.
    function register(tool){
      try{
        var p=mc.registerTool(tool);
        if(p&&typeof p.catch==="function") p.catch(function(){});
      }catch(e){}
    }
    register({
      name:"search_nodefony_docs",
      description:"Search the documentation of Nodefony, a full-stack Node.js framework (real-time WebSocket, SSE, gRPC, MCP, security). The pages are written in French: French words or technical terms (websocket, mcp, grpc, cbor, firewall) work best. Returns the best pages with their URL and the URL of their raw Markdown, which read_nodefony_doc_page reads.",
      inputSchema:{type:"object",properties:{
        query:{type:"string",description:"Words to search for"},
        limit:{type:"integer",minimum:1,maximum:20,description:"Number of pages returned (default ${SEARCH_DEFAULT_LIMIT})"}
      },required:["query"]},
      annotations:{readOnlyHint:true},
      execute:function(args){
        var limit=Math.min(20,Math.max(1,parseInt(args&&args.limit,10)||${SEARCH_DEFAULT_LIMIT}));
        return index().then(function(all){
          var r=window.__nfSearch(all,String(args&&args.query||""),limit);
          if(!r.hits.length) return text("No page matches \\""+r.query+"\\".");
          var bySlug={};
          all.forEach(function(d){bySlug[d.slug]=d;});
          var lines=r.hits.map(function(h,i){
            var d=bySlug[h.slug];
            var url=new URL(d?d.path:"",BASE).href;
            var ex=h.excerpts&&h.excerpts[0]?"\\n   "+h.excerpts[0].text:"";
            return (i+1)+". "+h.title+" ("+h.sectionLabel+")\\n   page: "+url+"\\n   markdown: "+url+"index.md"+ex;
          });
          var head=(r.correctedQuery?"Searched for \\""+r.correctedQuery+"\\" (typo corrected). ":"")+
            r.matched+" page(s) match, "+r.hits.length+" shown.";
          return text(head+"\\n"+lines.join("\\n"));
        }).catch(function(e){
          docs=null; // le prochain appel retente
          return text("The documentation search is unavailable right now ("+(e&&e.message||"error")+"). Try again later.");
        });
      }
    });
    register({
      name:"read_nodefony_doc_page",
      description:"Read one page of the Nodefony documentation as raw Markdown. Give the URL of a page of this site, for example one returned by search_nodefony_docs; any other site is refused.",
      inputSchema:{type:"object",properties:{
        url:{type:"string",description:"URL of a page of this site"}
      },required:["url"]},
      annotations:{readOnlyHint:true},
      execute:function(args){
        var u;
        try{u=new URL(String(args&&args.url||""),location.href);}catch(e){return Promise.resolve(text("Invalid URL."));}
        if(u.origin!==location.origin) return Promise.resolve(text("Only pages of "+location.origin+" can be read."));
        u.hash="";u.search="";
        if(!/\\.md$/.test(u.pathname)) u.pathname=u.pathname.replace(/\\/?$/,"/")+"index.md";
        return fetch(u.href).then(function(r){
          if(!r.ok) return text("Page not found (HTTP "+r.status+"): "+u.href);
          return r.text().then(function(md){
            var max=${READ_MAX_CHARS};
            return text(md.length>max?md.slice(0,max)+"\\n\\n[truncated: first "+max+" of "+md.length+" characters]":md);
          });
        }).catch(function(){
          return text("The page could not be read (network error): "+u.href);
        });
      }
    });
  }catch(e){}
})();
</script>`;
