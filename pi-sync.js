/**
 * Synchronisation avec le Raspberry Pi (MadPI) — remplace le SDK Supabase.
 *
 * Expose le même petit sous-ensemble que supabase-js utilisé par l'appli :
 *   supabase.createClient().from(table)
 *     .select(colonnes, { count, head }) .eq(col, val) .limit(n) .maybeSingle()
 *     .upsert(ligne) .delete().eq(col, val)
 * Chaque requête renvoie { data, error, count } comme Supabase.
 * Les données sont envoyées à /sync/<table> sur le même serveur que l'appli.
 */
(function () {
  class Requete {
    constructor(table) {
      this.table = table;
      this.methode = "GET";
      this.filtres = {};
      this.colonnes = "*";
      this.options = {};
      this.unique = false;
      this.limite = null;
      this.corps = null;
    }
    select(colonnes = "*", options = {}) {
      if (this.methode === "GET") { this.colonnes = colonnes; this.options = options || {}; }
      return this;
    }
    eq(colonne, valeur) { this.filtres[colonne] = valeur; return this; }
    limit(n) { this.limite = n; return this; }
    maybeSingle() { this.unique = true; return this; }
    upsert(ligne) { this.methode = "POST"; this.corps = ligne; return this; }
    delete() { this.methode = "DELETE"; return this; }

    async executer() {
      const base = `${location.origin}/sync/${encodeURIComponent(this.table)}`;
      const qs = new URLSearchParams(this.filtres).toString();
      const url = qs ? `${base}?${qs}` : base;
      try {
        let r;
        if (this.methode === "POST") {
          r = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(this.corps), credentials: "same-origin" });
        } else {
          r = await fetch(url, { method: this.methode, credentials: "same-origin", cache: "no-store" });
        }
        if (!r.ok) return { data: null, count: null, error: { message: `Le Pi a répondu ${r.status}` } };
        if (this.methode !== "GET") return { data: null, error: null };
        let lignes = await r.json();
        if (this.options.count) return { data: this.options.head ? null : lignes, count: lignes.length, error: null };
        if (this.colonnes && this.colonnes.trim() !== "*") {
          const cols = this.colonnes.split(",").map((c) => c.trim());
          lignes = lignes.map((l) => Object.fromEntries(cols.map((c) => [c, l[c]])));
        }
        if (this.limite != null) lignes = lignes.slice(0, this.limite);
        if (this.unique) return { data: lignes[0] || null, error: null };
        return { data: lignes, error: null };
      } catch (e) {
        return { data: null, count: null, error: { message: "Pi injoignable (Tailscale activé ?)" } };
      }
    }
    then(ok, ko) { return this.executer().then(ok, ko); }
  }

  window.supabase = { createClient: () => ({ from: (table) => new Requete(table) }) };
})();
