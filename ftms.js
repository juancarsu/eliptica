/**
 * Lectura de datos Bluetooth FTMS (Fitness Machine Service) y del pulsómetro.
 * Funciones puras: reciben un DataView y devuelven un objeto. Se usan en la página y en las pruebas.
 */
(function (raiz) {
  'use strict';

  const UUID = {
    FTMS: 0x1826,
    CROSS_TRAINER_DATA: 0x2ace,
    INDOOR_BIKE_DATA: 0x2ad2,
    RESISTANCE_RANGE: 0x2ad6,
    CONTROL_POINT: 0x2ad9,
    MACHINE_STATUS: 0x2ada,
    HR_SERVICE: 0x180d,
    HR_MEASUREMENT: 0x2a37
  };

  /** Lector secuencial little-endian. */
  function lector(dv) {
    let o = 0;
    const r = {
      quedan: () => dv.byteLength - o,
      u8: () => { const v = dv.getUint8(o); o += 1; return v; },
      u16: () => { const v = dv.getUint16(o, true); o += 2; return v; },
      s16: () => { const v = dv.getInt16(o, true); o += 2; return v; },
      u24: () => { const v = dv.getUint16(o, true) + (dv.getUint8(o + 2) << 16); o += 3; return v; }
    };
    return r;
  }

  /** Cross Trainer Data (0x2ACE). Flags de 24 bits. */
  function parseCrossTrainer(dv) {
    const r = lector(dv);
    const flags = r.u16() | (r.u8() << 16);
    const d = { tipo: 'cross_trainer', flags: flags };
    const bit = n => (flags >> n) & 1;
    try {
      if (!bit(0)) d.velocidad_kmh = r.u16() / 100;           // 0 = «More Data» ausente → hay velocidad
      if (bit(1)) d.velocidad_media_kmh = r.u16() / 100;
      if (bit(2)) d.distancia_m = r.u24();
      if (bit(3)) { d.pasos_min = r.u16(); d.pasos_min_medio = r.u16(); }
      if (bit(4)) d.zancadas = r.u16() / 10;
      if (bit(5)) { d.desnivel_pos = r.u16(); d.desnivel_neg = r.u16(); }
      if (bit(6)) { d.inclinacion = r.s16() / 10; d.rampa = r.s16() / 10; }
      if (bit(7)) d.resistencia_bruta = r.s16();
      if (bit(8)) d.potencia_w = r.s16();
      if (bit(9)) d.potencia_media_w = r.s16();
      if (bit(10)) { d.kcal_total = r.u16(); d.kcal_hora = r.u16(); d.kcal_min = r.u8(); }
      if (bit(11)) d.fc = r.u8();
      if (bit(12)) d.met = r.u8() / 10;
      if (bit(13)) d.tiempo_s = r.u16();
      if (bit(14)) d.restante_s = r.u16();
    } catch (e) {
      d.incompleto = true; // paquete más corto de lo que anuncian los flags
    }
    return d;
  }

  /** Indoor Bike Data (0x2AD2). Algunas elípticas se anuncian así. Flags de 16 bits. */
  function parseIndoorBike(dv) {
    const r = lector(dv);
    const flags = r.u16();
    const d = { tipo: 'indoor_bike', flags: flags };
    const bit = n => (flags >> n) & 1;
    try {
      if (!bit(0)) d.velocidad_kmh = r.u16() / 100;
      if (bit(1)) d.velocidad_media_kmh = r.u16() / 100;
      if (bit(2)) d.rpm = r.u16() / 2;
      if (bit(3)) d.rpm_media = r.u16() / 2;
      if (bit(4)) d.distancia_m = r.u24();
      if (bit(5)) d.resistencia_bruta = r.s16();
      if (bit(6)) d.potencia_w = r.s16();
      if (bit(7)) d.potencia_media_w = r.s16();
      if (bit(8)) { d.kcal_total = r.u16(); d.kcal_hora = r.u16(); d.kcal_min = r.u8(); }
      if (bit(9)) d.fc = r.u8();
      if (bit(10)) d.met = r.u8() / 10;
      if (bit(11)) d.tiempo_s = r.u16();
      if (bit(12)) d.restante_s = r.u16();
    } catch (e) {
      d.incompleto = true;
    }
    return d;
  }

  /** Supported Resistance Level Range (0x2AD6): mínimo, máximo e incremento (sint16, sint16, uint16). */
  function parseRangoResistencia(dv) {
    const r = lector(dv);
    return { min: r.s16(), max: r.s16(), incremento: r.u16() };
  }

  /** Heart Rate Measurement (0x2A37). */
  function parseFC(dv) {
    const flags = dv.getUint8(0);
    return { fc: (flags & 1) ? dv.getUint16(1, true) : dv.getUint8(1) };
  }

  /**
   * Factor entre el valor bruto de resistencia y el nivel de la consola.
   * El estándar usa décimas (nivel 7 = 70), pero algunas máquinas envían el nivel tal cual.
   * Se decide con el máximo del rango: con 15 niveles, un máximo > 20 indica décimas.
   */
  function factorResistencia(rango) {
    if (!rango || !rango.max) return 10;
    return rango.max > 20 ? 10 : 1;
  }

  /**
   * Deduce de un valor real si la máquina envía el nivel tal cual (1) o en décimas (10).
   * La EL 540 anuncia un rango 10-150 (décimas) pero envía el nivel tal cual (nivel 1 = 1).
   * Devuelve null si el valor no permite saberlo.
   */
  function detectarFactorDatos(rango, bruto) {
    if (bruto == null || !rango || !rango.max) return null;
    if (rango.min > 1 && bruto > 0 && bruto < rango.min) return 1;
    if (rango.max > 20 && bruto > rango.max / 10) return 10;
    return null;
  }

  /**
   * Orden «Set Target Resistance Level» (opcode 0x04).
   * FTMS 1.0 define el parámetro como uint8 (1 byte) y versiones posteriores como sint16 (2 bytes);
   * cada fabricante usa uno, así que se prueban ambos.
   */
  function ordenResistencia(nivel, factor, bytes) {
    const v = Math.round(nivel * factor);
    if (bytes === 1) return new Uint8Array([0x04, Math.max(0, Math.min(255, v))]);
    return new Uint8Array([0x04, v & 0xff, (v >> 8) & 0xff]);
  }

  /** Formatos a probar para cambiar el nivel, empezando por el preferido. */
  function formatosResistencia(factorPreferido, guardado) {
    const otro = factorPreferido === 10 ? 1 : 10;
    const lista = [
      { factor: factorPreferido, bytes: 2 }, { factor: factorPreferido, bytes: 1 },
      { factor: otro, bytes: 2 }, { factor: otro, bytes: 1 }
    ];
    if (guardado) {
      const i = lista.findIndex(f => f.factor === guardado.factor && f.bytes === guardado.bytes);
      if (i > 0) lista.unshift(lista.splice(i, 1)[0]);
    }
    return lista;
  }

  /** Respuesta del Control Point: [0x80, opcode, resultado]. */
  function parseRespuestaControl(dv) {
    if (dv.byteLength < 3 || dv.getUint8(0) !== 0x80) return null;
    return { opcode: dv.getUint8(1), resultado: dv.getUint8(2) };
  }

  const RESULTADOS_CONTROL = {
    1: 'aceptado', 2: 'orden no admitida', 3: 'valor no válido',
    4: 'la máquina no pudo hacerlo', 5: 'control no concedido'
  };

  /** Zona (1-5) según % de la FC máxima, igual que Polar. 0 si está por debajo del 50 %. */
  function zonaFC(fc, fcMax) {
    if (!fc || !fcMax) return 0;
    const p = fc / fcMax;
    if (p < 0.5) return 0;
    if (p < 0.6) return 1;
    if (p < 0.7) return 2;
    if (p < 0.8) return 3;
    if (p < 0.9) return 4;
    return 5;
  }

  /** Extrae un rango «110-120 ppm» / «110 a 120» de un texto. */
  function rangoDeTexto(t) {
    const m = String(t || '').match(/(\d{2,3})\s*(?:-|–|a)\s*(\d{2,3})/);
    return m ? { min: Number(m[1]), max: Number(m[2]) } : null;
  }

  /**
   * Control automático: decide el siguiente nivel para mantener la FC en [min, max].
   * Reglas prudentes: un nivel cada vez, espera entre cambios y no actúa si la cadencia cae.
   */
  function decidirNivel(estado) {
    const { fc, objetivo, nivel, minNivel, maxNivel, segDesdeCambio, esperaSeg } = estado;
    if (!fc || !objetivo || nivel == null) return nivel;
    if (segDesdeCambio < (esperaSeg || 45)) return nivel;
    const margen = 2;
    if (fc > objetivo.max + margen && nivel > minNivel) return nivel - 1;
    if (fc < objetivo.min - margen && nivel < maxNivel) return nivel + 1;
    return nivel;
  }

  /** Resumen de una lista de muestras {t, fc, nivel, cad, w, dist, kcal}. */
  function resumir(muestras, fcMax) {
    const conValor = k => muestras.filter(m => m[k] != null && !isNaN(m[k]));
    const media = k => { const a = conValor(k); return a.length ? a.reduce((s, m) => s + m[k], 0) / a.length : null; };
    const max = k => { const a = conValor(k); return a.length ? Math.max.apply(null, a.map(m => m[k])) : null; };
    const ultimo = k => { const a = conValor(k); return a.length ? a[a.length - 1][k] : null; };
    const r1 = v => v == null ? null : Math.round(v * 10) / 10;

    const porNivel = {};
    const porZona = { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0 };
    muestras.forEach(m => {
      if (m.nivel != null) porNivel[m.nivel] = (porNivel[m.nivel] || 0) + 1;
      const z = zonaFC(m.fc, fcMax);
      if (z) porZona['Z' + z] += 1;
    });
    const nivelPrincipal = Object.keys(porNivel).sort((a, b) => porNivel[b] - porNivel[a])[0];

    return {
      duracion_min: r1(muestras.length / 60),
      fc_media: media('fc') == null ? null : Math.round(media('fc')),
      fc_max: max('fc'),
      nivel_principal: nivelPrincipal == null ? null : Number(nivelPrincipal),
      nivel_medio: r1(media('nivel')),
      minutos_por_nivel: Object.keys(porNivel).reduce((o, k) => { o[k] = r1(porNivel[k] / 60); return o; }, {}),
      cadencia_media: r1(media('cad')),
      potencia_media_w: media('w') == null ? null : Math.round(media('w')),
      potencia_max_w: max('w'),
      distancia_m: ultimo('dist'),
      kcal_consola: ultimo('kcal'),
      minutos_por_zona: Object.keys(porZona).reduce((o, k) => { o[k] = r1(porZona[k] / 60); return o; }, {})
    };
  }

  const api = {
    UUID, parseCrossTrainer, parseIndoorBike, parseRangoResistencia, parseFC,
    factorResistencia, detectarFactorDatos, ordenResistencia, formatosResistencia, parseRespuestaControl, RESULTADOS_CONTROL, zonaFC, rangoDeTexto, decidirNivel, resumir
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.FTMS = api;
})(typeof window !== 'undefined' ? window : this);
