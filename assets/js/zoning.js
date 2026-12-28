const Zoning = (() => {
  const registeredNames = {
    RDA: "Residencial de Densidad Alta", RDM: "Residencial de Densidad Media",
    RDB: "Residencial de Densidad Baja", CV: "Comercio Vecinal", CZ: "Comercio Zonal",
    OU: "Otros Usos", ZRP: "Zona de Recreación Pública",
  };
  function name(code, mode, styles) {
    if (!code) return "Sin clasificación";
    if (mode === "registered") return registeredNames[code] || code;
    const label = styles.dus[code]?.label || code;
    return label.startsWith(code + " ") ? label.slice(code.length).trim() : label;
  }
  function color(code, mode, styles) {
    return styles[mode]?.[code]?.color || "#aab4b5";
  }
  function textColor(hex) {
    const rgb = hex.replace("#","").match(/.{2}/g).map(v => parseInt(v,16)/255)
      .map(v => v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4);
    return 0.2126*rgb[0]+0.7152*rgb[1]+0.0722*rgb[2] < 0.179 ? "#ffffff" : "#17352d";
  }
  function expression(mode, styles) {
    const field = mode === "registered" ? "zona_registrada" : "zona_mapa_dus";
    const expr = ["match", ["get", field]];
    for (const [code, style] of Object.entries(styles[mode])) expr.push(code, style.color);
    return [...expr, "#aab4b5"];
  }
  function build(parcels, legacy, styles) {
    const old = new Map(legacy.features.map(f => [String(f.properties.id), f.properties]));
    const canonical = new Map();
    for (const f of parcels.features) {
      const p=f.properties, id=p.COD_LOTE;
      if (!id) continue;
      const previous=canonical.get(id), previousMatches=previous && previous.ZONIFI_DUS === old.get(id)?.zona;
      const matches=p.ZONIFI_DUS === old.get(id)?.zona;
      if (!previous || (matches && !previousMatches) || (matches === previousMatches && (p.Area_m2 || 0) > (previous.Area_m2 || 0)))
        canonical.set(id,p);
    }
    return {type:"FeatureCollection", features:parcels.features.map(f => {
      const p=f.properties, code=p.COD_LOTE, legacyProps=old.get(code) || {};
      const id=code && canonical.get(code)===p ? code : code ? `${code}~${p.SOURCE_ROW}` : `registro~${p.SOURCE_ROW}`;
      const dus=p.ZONIFI_DUS || "", registered=p.ZON_VIG || "";
      const mapDus=dus || (["ZRP","OU","ZARQ"].includes(registered) ? registered : "");
      return {...f, properties:{...legacyProps, id, cod_lote:code || "", cuc:p.CUC || "",
        sector:p.SECTOR ?? "", area_m2:p.Area_m2, zona:dus || "SIN",
        zona_nombre:name(dus,"dus",styles), zona_registrada:registered, zona_dus:dus, zona_mapa_dus:mapDus,
        subzona:p.Subzona || "", source_row:p.SOURCE_ROW}};
    })};
  }
  return {name,color,textColor,expression,build};
})();
if (typeof module !== "undefined" && module.exports) module.exports = Zoning;
