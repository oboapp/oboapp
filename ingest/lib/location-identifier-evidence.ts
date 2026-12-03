import type { ExtractedLocations } from "./extract-locations.schema";
import type { IngestErrorRecorder } from "./ingest-errors";

const SCHOOL_ABBREVIATIONS =
  "СУ|СОУ|ОУ|НОУ|НУ|ППМГ|НПМГ|ПМГ|МГ|ПГ|НПГ|НГ|ЕГ|СГ|СЕУ|НЕГ|ПЕГ";
const SCHOOL_NAME =
  String.raw`(?:(?:(?:средно(?:\s+общообразователно)?|основно|начално|обединено)\s+)?училище|(?:професионална|профилирана|езикова|математическа|природо[-‑–]математическа)\s+гимназия)`;

function numberedFacilityPattern(abbreviations: string, name: string): RegExp {
  const facilityType = String.raw`(?:${abbreviations}|${name})`;
  const numberFirst = String.raw`(?:№\s*)?(\d+)(?:\.|[-‑–](?:ви|ри|ти|ми|та|то|мо|ро|во|те))?\s*${facilityType}(?![\p{L}\p{N}])`;
  const typeFirst = String.raw`(?:(?:${abbreviations})(?:\s*№\s*|\s+)|${name}\s*№\s*)(\d+)(?![\p{L}\p{N}]|\.\d)`;

  return new RegExp(
    String.raw`(?<![\p{L}\p{N}.])(?:${numberFirst}|${typeFirst})`,
    "giu",
  );
}

const NUMBERED_SCHOOL = numberedFacilityPattern(SCHOOL_ABBREVIATIONS, SCHOOL_NAME);
const NUMBERED_KINDERGARTEN = numberedFacilityPattern(
  "ДГ|ЦДГ",
  String.raw`детска\s+градина`,
);
const PARCEL_IDENTIFIER =
  /(?<![\p{L}\p{N}.])\d{5}\.\d+\.\d+(?![\p{L}\p{N}]|\.[\p{L}\p{N}])/gu;

function canonicalFacilityNumber(number: string): string {
  return number.replace(/^0+(?=\d)/, "");
}

function matchingFacilityNumbers(input: string, pattern: RegExp): Set<string> {
  return new Set(
    Array.from(input.matchAll(pattern), (match) =>
      canonicalFacilityNumber(match[1] ?? match[2]),
    ),
  );
}

export function getLocationIdentifierEvidence(input: string) {
  return {
    facilities: {
      school: matchingFacilityNumbers(input, NUMBERED_SCHOOL),
      kindergarten: matchingFacilityNumbers(input, NUMBERED_KINDERGARTEN),
    },
    parcels: new Set(
      Array.from(input.matchAll(PARCEL_IDENTIFIER), (match) => match[0]),
    ),
  };
}

export function filterUnsupportedLocationIdentifiers(
  locations: ExtractedLocations,
  evidence: ReturnType<typeof getLocationIdentifierEvidence>,
  ingestErrors?: IngestErrorRecorder,
): ExtractedLocations {
  const educationalFacilities = locations.educationalFacilities.filter(
    ({ type, number }) =>
      evidence.facilities[type].has(canonicalFacilityNumber(number)),
  );
  const cadastralProperties = locations.cadastralProperties.filter(
    ({ identifier }) => evidence.parcels.has(identifier),
  );
  const unsupportedFacilities =
    locations.educationalFacilities.length - educationalFacilities.length;
  const unsupportedParcels =
    locations.cadastralProperties.length - cadastralProperties.length;

  if (unsupportedFacilities > 0) {
    ingestErrors?.warn(
      `Ignored ${unsupportedFacilities} educational facility references without a matching identifier in the source text`,
    );
  }
  if (unsupportedParcels > 0) {
    ingestErrors?.warn(
      `Ignored ${unsupportedParcels} cadastral properties without a complete matching identifier in the source text`,
    );
  }

  return { ...locations, educationalFacilities, cadastralProperties };
}
