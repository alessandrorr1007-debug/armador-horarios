/**
 * @fileoverview Motor de resolución combinatoria de horarios con ligas y restricciones de créditos.
 * Implementa el algoritmo de backtracking con poda con preservación estricta de ligas.
 */

import { DAY_ALIASES, APP_CONFIG } from './config.js';
import { timeStringToMin, generateId } from './utils.js';
import { calculateSolutionMetrics } from './metrics.js';

/**
 * Verifica si existe cruce de horarios entre una sección candidata y las secciones ya seleccionadas en un combo interno.
 * @param {Object} targetSection - Sección que se desea agregar.
 * @param {Array<Object>} currentCombo - Secciones ya acumuladas en el combo.
 * @returns {boolean} True si hay colisión horaria.
 */
export function hasInternalOverlap(targetSection, currentCombo) {
  for (const sec of currentCombo) {
    for (const slotA of targetSection.slots) {
      for (const slotB of sec.slots) {
        if (slotA.day === slotB.day) {
          if (slotA.startMin < slotB.endMin && slotB.startMin < slotA.endMin) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * Verifica si un grupo de secciones (un curso completo o su combo teoría+práctica) colisiona con la selección acumulada.
 * @param {Array<Object>} optionGroup - Grupo de secciones del curso.
 * @param {Array<Object>} selectedSections - Secciones ya elegidas en la solución parcial.
 * @returns {boolean} True si hay cruce con alguna sección ya elegida.
 */
export function hasOverlapWithSelection(optionGroup, selectedSections) {
  for (const targetSection of optionGroup) {
    for (const selected of selectedSections) {
      for (const slotA of targetSection.slots) {
        for (const slotB of selected.slots) {
          if (slotA.day === slotB.day) {
            if (slotA.startMin < slotB.endMin && slotB.startMin < slotA.endMin) {
              return true;
            }
          }
        }
      }
    }
  }
  return false;
}

/**
 * Compara dos soluciones para ordenar el listado según criterios de conveniencia.
 * @param {Object} a - Solución A.
 * @param {Object} b - Solución B.
 * @param {Object} [options={}] - Parámetros de ordenamiento.
 * @param {string} [options.sortBy='deadTime'] - Desempate entre cargas equivalentes.
 * @returns {number}
 */
export function compareSolutions(a, b, options = {}) {
  const courses = (b.includedCourseIds?.length ?? b.selection?.length ?? 0)
    - (a.includedCourseIds?.length ?? a.selection?.length ?? 0);
  const credits = (b.totalCredits || 0) - (a.totalCredits || 0);
  const gaps = a.totalDeadTimeMin - b.totalDeadTimeMin;
  const days = a.activeDaysCount - b.activeDaysCount;
  const conflict =
    Number(Boolean(a.hasUnavailabilityConflict)) - Number(Boolean(b.hasUnavailabilityConflict));

  if (options.sortBy === 'credits') return conflict || credits || courses || gaps || days;
  if (courses) return courses;
  if (conflict) return conflict;
  if (options.sortBy === 'days') return days || gaps || credits;
  if (options.sortBy === 'efficiency') {
    return b.efficiencyPct - a.efficiencyPct || gaps || days || credits;
  }
  return gaps || days || credits;
}

/**
 * Resuelve las combinaciones de horarios respetando ligas, cursos obligatorios y límite de créditos.
 * @param {Array<Object>} courses - Lista de cursos con sus secciones.
 * @param {number} [creditLimit=0] - Límite de créditos (0 = sin límite).
 * @param {Array<Object>} [unavailabilityBlocks=[]] - Bloques de indisponibilidad.
 * @param {Object} [solverOptions={}] - Criterio de orden y cantidad de resultados a conservar.
 * @returns {Array<Object>|{error: string, courses: string[]}}
 */
export function solveSchedulesWithLigas(...args) {
  const search = scheduleSearch(...args);
  let step = search.next();
  while (!step.done) {
    args[3]?.onProgress?.(step.value);
    step = search.next();
  }
  return step.value;
}

// El navegador también puede avanzar por tandas si no dispone de Web Workers.
export function* scheduleSearch(
  courses,
  creditLimit = 0,
  unavailabilityBlocks = [],
  solverOptions = {}
) {
  const useCreditLimit = creditLimit > 0;
  const maxSolutions = solverOptions.maxSolutions || APP_CONFIG.MAX_SOLUTIONS_LIMIT;

  const courseCreditsList = [];
  const courseOptionsList = courses.map((course, idx) => {
    courseCreditsList[idx] = Number(course.creditosCurso) || 0;
    const allSections = course.sections;

    // Solo se consideran secciones ABIERTAS y marcadas como incluidas
    const activeSections = allSections.filter((s) => {
      return s.estado !== 'CERRADO' && s.incluirEnArmado === true;
    });

    const mappedSections = activeSections.map((s) => {
      const slotObjects =
        s.slots && s.slots.length > 0
          ? s.slots.map((sl) => {
              const dayIdx =
                DAY_ALIASES[sl.dia ? sl.dia.toLowerCase().replace(',', '') : 'lun'] ?? 0;
              const startMin = timeStringToMin(sl.horaInicio || '08:00 AM');
              const endMin = timeStringToMin(sl.horaFin || '10:00 AM');
              return {
                day: dayIdx,
                startMin,
                endMin,
                aula: sl.aula || s.aula || 'Aula N/A'
              };
            })
          : [
              {
                day:
                  DAY_ALIASES[s.dia ? s.dia.toLowerCase().replace(',', '') : 'lun'] ?? 0,
                startMin: timeStringToMin(s.horaInicio || '08:00 AM'),
                endMin: timeStringToMin(s.horaFin || '10:00 AM'),
                aula: s.aula || 'Aula N/A'
              }
            ];

      return {
        courseId: course.codigo,
        courseName: `${course.codigo} - ${course.nombre}`,
        sectionId: s.nrc || generateId('sec'),
        sectionCode: `Sec ${s.secc || '01'} (NRC ${s.nrc || 'N/A'})`,
        professor: s.docente || 'Docente asignado',
        idLiga: s.idLiga,
        tipoLiga:
          s.tipoLiga || (s.idLiga ? s.idLiga.charAt(0).toUpperCase() : null),
        grupoLiga:
          s.grupoLiga || (s.idLiga ? s.idLiga.replace(/\D/g, '') : null),
        courseCredits: course.creditosCurso || 0,
        slots: slotObjects
      };
    });

    const hasLigas = mappedSections.some((s) => s.grupoLiga);

    if (!hasLigas) {
      return mappedSections.map((sec) => [sec]);
    }

    const groupStructures = {};
    allSections.forEach((s) => {
      const gNum = s.grupoLiga || (s.idLiga ? s.idLiga.replace(/\D/g, '') : null);
      const tType =
        s.tipoLiga || (s.idLiga ? s.idLiga.charAt(0).toUpperCase() : null);
      if (gNum && tType) {
        if (!groupStructures[gNum]) groupStructures[gNum] = new Set();
        groupStructures[gNum].add(tType);
      }
    });

    const activeGroups = {};
    mappedSections.forEach((sec) => {
      const gNum = sec.grupoLiga;
      if (!activeGroups[gNum]) activeGroups[gNum] = {};
      const tType = sec.tipoLiga || 'UNICO';
      if (!activeGroups[gNum][tType]) activeGroups[gNum][tType] = [];
      activeGroups[gNum][tType].push(sec);
    });

    const validCourseOptions = [];

    Object.entries(activeGroups).forEach(([gNum, typeMap]) => {
      const requiredTypes = groupStructures[gNum]
        ? Array.from(groupStructures[gNum])
        : Object.keys(typeMap);
      const availableTypes = Object.keys(typeMap);

      const isCompleteGroup = requiredTypes.every((req) =>
        availableTypes.includes(req)
      );
      if (!isCompleteGroup) {
        return;
      }

      const subKeys = Object.keys(typeMap);

      function combineSubKeys(subIdx, currentCombo) {
        if (subIdx === subKeys.length) {
          validCourseOptions.push([...currentCombo]);
          return;
        }

        const currentSubKey = subKeys[subIdx];
        const candidateSections = typeMap[currentSubKey];

        for (const candidate of candidateSections) {
          if (!hasInternalOverlap(candidate, currentCombo)) {
            currentCombo.push(candidate);
            combineSubKeys(subIdx + 1, currentCombo);
            currentCombo.pop();
          }
        }
      }

      combineSubKeys(0, []);
    });

    return validCourseOptions;
  });

  const hasMandatory = courses.some((c) => c.obligatorio);
  const mandatoryIndices = [];
  const optionalIndices = [];

  courses.forEach((c, i) => {
    if (c.obligatorio) mandatoryIndices.push(i);
    else optionalIndices.push(i);
  });

  if (hasMandatory) {
    const mandatoryNoSections = mandatoryIndices.filter(
      (i) => courseOptionsList[i].length === 0
    );
    if (mandatoryNoSections.length > 0) {
      return {
        error: 'mandatory_no_sections',
        courses: mandatoryNoSections.map((i) => courses[i].codigo)
      };
    }
  }

  // Explorar primero los cursos con menos alternativas reduce los cruces tardíos.
  const byOptions = (a, b) => courseOptionsList[a].length - courseOptionsList[b].length;
  const order = [
    ...mandatoryIndices.sort(byOptions),
    ...optionalIndices.filter(i => courseOptionsList[i].length).sort(byOptions)
  ];
  const requiredCredits = mandatoryIndices.reduce((sum, i) => sum + courseCreditsList[i], 0);
  const exceedsWarning = useCreditLimit && requiredCredits > creditLimit;
  const budget = useCreditLimit ? Math.max(requiredCredits, creditLimit) : Infinity;
  // Coste mínimo de añadir k cursos del tramo pendiente, ignorando cruces.
  const costs = order.map((_, pos) => {
    const prices = order.slice(pos).map(i => courseCreditsList[i]).sort((a, b) => a - b);
    const prefix = [0];
    for (const price of prices) prefix.push(prefix[prefix.length - 1] + price);
    return prefix;
  });
  costs.push([0]);
  const best = [];
  const selection = [];
  const included = [];

  // El límite restringe los resultados guardados, no las combinaciones examinadas.
  function consider(totalCredits) {
    if (!included.length) return;
    evaluated++;
    const candidate = {
      ...calculateSolutionMetrics(selection, unavailabilityBlocks),
      totalCredits, exceedsWarning, includedCourseIds: included
    };
    let low = 0;
    let high = best.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compareSolutions(candidate, best[mid], solverOptions) < 0) high = mid;
      else low = mid + 1;
    }
    if (low >= maxSolutions) return;
    best.splice(low, 0, {
      ...candidate, selection: [...selection], includedCourseIds: [...included]
    });
    if (best.length > maxSolutions) best.pop();
  }

  // Cada rama ocupa una fracción del espacio de búsqueda. Al podarla se
  // avanza hasta la siguiente, sin sumar horarios que nunca se evaluaron.
  let evaluated = 0;
  let visits = 0;
  let nextUpdate = Date.now() + 100;
  yield { percent: 0, evaluated };
  function* search(pos, credits, start, width) {
    if (++visits % 256 === 0 && Date.now() >= nextUpdate) {
      yield { percent: Math.min(99, Math.floor(start * 100)), evaluated };
      nextUpdate = Date.now() + 100;
    }
    // Un curso puede incluir varias secciones ligadas, pero solo cuenta una vez.
    if (best.length === maxSolutions && solverOptions.sortBy !== 'credits') {
      const needed = best[best.length - 1].includedCourseIds.length - included.length;
      if (needed >= costs[pos].length || (needed > 0 && credits + costs[pos][needed] > budget)) {
        return;
      }
    }
    if (pos === order.length) {
      consider(credits);
      return;
    }

    const idx = order[pos];
    const nextCredits = credits + courseCreditsList[idx];
    const options = courseOptionsList[idx];
    const part = width / (options.length + (courses[idx].obligatorio ? 0 : 1));
    if (nextCredits <= budget) {
      for (let i = 0; i < options.length; i++) {
        const group = options[i];
        if (hasOverlapWithSelection(group, selection)) continue;
        selection.push(...group);
        included.push(idx);
        yield* search(pos + 1, nextCredits, start + i * part, part);
        included.pop();
        selection.length -= group.length;
      }
    }
    if (!courses[idx].obligatorio) {
      yield* search(pos + 1, credits, start + options.length * part, part);
    }
  }

  yield* search(0, 0, 0, 1);
  yield { percent: 100, evaluated };
  if (!best.length && hasMandatory) {
    return { error: 'mandatory_conflict', courses: mandatoryIndices.map(i => courses[i].codigo) };
  }
  return best;
}
