export const ORDER = ['AUTOFIX', 'PROPOSE', 'ESCALATE', 'REFUSE'];

const TABLE = {
  'CKV_AWS_18': { decision: 'AUTOFIX', sonar: 'S6258', reason: 'logging via new aws_s3_bucket_logging' },
  'CKV_AWS_21': { decision: 'AUTOFIX', sonar: 'S6252', reason: 'versioning enabled' },
  'CKV_AWS_19': { decision: 'AUTOFIX', sonar: 'S6245', reason: 'encryption enabled' },
  'CKV2_AWS_6': { decision: 'AUTOFIX', sonar: 'S6281', reason: 'public access block' },
  'CKV2_AWS_61': { decision: 'AUTOFIX', sonar: null, reason: 'default policy' },
  'CKV_AWS_16': { decision: 'PROPOSE', sonar: 'S6303', reason: 'RDS encryption forces replacement' },
  'CKV_AWS_3': { decision: 'PROPOSE', sonar: 'S6275', reason: 'EBS encryption' },
  'CKV_AWS_144': { decision: 'PROPOSE', sonar: null, reason: 'S3 cross-region replication' },
  'CKV_AWS_145': { decision: 'PROPOSE', sonar: null, reason: 'S3 KMS default encryption' },
  'CKV2_AWS_62': { decision: 'PROPOSE', sonar: null, reason: 'S3 notification / policy' }
};

export function tableDecision(checkId) {
  const entry = TABLE[checkId];
  if (!entry) return 'ESCALATE';
  return entry.decision;
}

export function tableEntry(checkId) {
  const entry = TABLE[checkId];
  if (!entry) {
    return { decision: 'ESCALATE', why: 'not in policy table', sonar: null };
  }
  return {
    decision: entry.decision,
    why: entry.reason,
    sonar: entry.sonar
  };
}

export function admit(checkId, proposed) {
  const tableDec = tableDecision(checkId);
  const tIdx = ORDER.indexOf(tableDec);
  const pIdx = ORDER.indexOf(proposed);

  let final = 'ESCALATE';
  let tableWhy = TABLE[checkId] ? TABLE[checkId].reason : 'Unknown check';

  if (tIdx === -1 || pIdx === -1) {
    final = 'ESCALATE';
  } else {
    const finalIdx = Math.max(tIdx, pIdx);
    final = ORDER[finalIdx];
  }

  const tightened = ORDER.indexOf(final) > pIdx;

  return {
    final,
    table: tableDec,
    proposed,
    tightened,
    tableWhy
  };
}
