import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  MatchQuestionSchema,
  type LocalQuestionPack,
  type MatchQuestionInput,
  type QuestionType,
} from '../../contracts/api';
import { NimbusApiClient } from '../../lib/api-client';
import {
  DRAFT_STORAGE_KEY,
  STARTER_QUESTIONS,
  readStoredQuestionPacks,
  writeStoredQuestionPacks,
} from '../../lib/question-packs-store';
import {
  serializeQuestionsToCsv,
  serializeQuestionsToXlsx,
  stageQuestionFileImport,
  type StagedImportResult,
} from '../../lib/spreadsheet';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';

export interface QuestionBankWorkspaceProps {
  readonly api?: NimbusApiClient | null;
  readonly onPacksChanged?: (packs: readonly LocalQuestionPack[]) => void;
  readonly onUsePackInMatch?: (pack: LocalQuestionPack) => void;
}

const OPTION_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

function makeId(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 14);
}

function createBlankQuestion(orderIndex: number): MatchQuestionInput {
  return {
    questionId: `q_${makeId().slice(0, 10)}`,
    orderIndex,
    questionType: 'MULTIPLE_CHOICE',
    prompt: '',
    options: [
      { optionId: 'a', label: '' },
      { optionId: 'b', label: '' },
      { optionId: 'c', label: '' },
      { optionId: 'd', label: '' },
    ],
    correctOptionId: 'a',
    explanation: '',
    timeLimitSec: 60,
    basePoints: 500,
  };
}

function isQuestionEntryValid(q: MatchQuestionInput): boolean {
  const res = MatchQuestionSchema.safeParse(q);
  if (!res.success) return false;
  if ((q.questionType ?? 'MULTIPLE_CHOICE') === 'EXACT_MATCH') {
    const accepted = q.acceptedAnswers && q.acceptedAnswers.length > 0 ? q.acceptedAnswers : [q.correctOptionId];
    return accepted.some((a) => a.trim().length > 0);
  }
  return q.options.some((o) => o.optionId === q.correctOptionId);
}

function readDraft(): {
  title: string;
  topic: string;
  questions: MatchQuestionInput[];
} | null {
  try {
    const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed.title !== 'string' ||
      typeof parsed.topic !== 'string' ||
      !Array.isArray(parsed.questions) ||
      parsed.questions.length < 1 ||
      parsed.questions.length > 500
    ) {
      return null;
    }
    return parsed as { title: string; topic: string; questions: MatchQuestionInput[] };
  } catch {
    return null;
  }
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function slugify(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'nimbus-question-pack'
  );
}

export function QuestionBankWorkspace({
  api: providedApi,
  onPacksChanged,
  onUsePackInMatch,
}: QuestionBankWorkspaceProps) {
  const apiClient = useMemo(
    () => providedApi ?? new NimbusApiClient(),
    [providedApi],
  );

  const [packs, setPacks] = useState<LocalQuestionPack[]>(() => readStoredQuestionPacks());
  const [cloudSynced, setCloudSynced] = useState(false);
  const [serverPackIds, setServerPackIds] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmDeletePackId, setConfirmDeletePackId] = useState<string | null>(null);
  const initialDraft = useRef(readDraft()).current;

  const [activePackId, setActivePackId] = useState<string | null>(() => packs[0]?.packId ?? null);
  const [title, setTitle] = useState<string>(
    () => packs[0]?.title ?? initialDraft?.title ?? 'NIMBUS Buildathon Qualifier Pack',
  );
  const [topic, setTopic] = useState<string>(
    () => packs[0]?.topic ?? initialDraft?.topic ?? 'Computer Science',
  );
  const [questions, setQuestions] = useState<MatchQuestionInput[]>(() =>
    packs[0]
      ? packs[0].questions.map((q) => ({ ...q, options: q.options.map((o) => ({ ...o })) }))
      : initialDraft?.questions ?? STARTER_QUESTIONS.map((q) => ({ ...q, options: q.options.map((o) => ({ ...o })) })),
  );

  const [subView, setSubView] = useState<'editor' | 'import' | 'preview'>('editor');
  const [packQuery, setPackQuery] = useState('');
  const [packTopicFilter, setPackTopicFilter] = useState('ALL');
  const [packCountFilter, setPackCountFilter] = useState<'ALL' | '1-5' | '6-15' | '16+'>('ALL');
  const [questionQuery, setQuestionQuery] = useState('');
  const [questionTopicFilter, setQuestionTopicFilter] = useState('ALL');
  const [timeFilter, setTimeFilter] = useState<'ALL' | '60' | '120' | 'CUSTOM'>('ALL');
  const [previewIndex, setPreviewIndex] = useState(0);
  const [previewRevealAnswer, setPreviewRevealAnswer] = useState(true);

  const [stagedImport, setStagedImport] = useState<StagedImportResult | null>(null);
  const [importError, setImportError] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState('');

  // AI Question Generator Prompt Studio & Paste JSON state
  const [aiTopic, setAiTopic] = useState('Distributed Systems & Computer Networks');
  const [aiCount, setAiCount] = useState(10);
  const [aiTimeSec, setAiTimeSec] = useState(60);
  const [aiBasePoints, setAiBasePoints] = useState(500);
  const [aiQuestionType, setAiQuestionType] = useState<'MULTIPLE_CHOICE' | 'EXACT_MATCH'>('MULTIPLE_CHOICE');
  const [pastedJsonText, setPastedJsonText] = useState('');
  const [aiCopied, setAiCopied] = useState(false);

  const aiPromptTemplate = useMemo(() => {
    const safeCount = Math.max(1, Math.min(100, Math.round(aiCount) || 10));
    const safeTime = Math.max(5, Math.min(3600, Math.round(aiTimeSec) || 60));
    const safePoints = Math.max(1, Math.min(100_000, Math.round(aiBasePoints) || 500));
    const exampleQuestion =
      aiQuestionType === 'EXACT_MATCH'
        ? `    {
      "questionId": "q_001",
      "orderIndex": 0,
      "questionType": "EXACT_MATCH",
      "topic": "${aiTopic.trim() || 'General'}",
      "prompt": "Question text ending with a blank or concise short-answer prompt",
      "options": [],
      "correctOptionId": "primary exact answer",
      "acceptedAnswers": ["primary exact answer", "accepted alias"],
      "explanation": "Short rationale shown after answer reveal",
      "timeLimitSec": ${safeTime},
      "basePoints": ${safePoints}
    }`
        : `    {
      "questionId": "q_001",
      "orderIndex": 0,
      "questionType": "MULTIPLE_CHOICE",
      "topic": "${aiTopic.trim() || 'General'}",
      "prompt": "Clear multiple-choice question text",
      "options": [
        { "optionId": "a", "label": "Option A" },
        { "optionId": "b", "label": "Option B" },
        { "optionId": "c", "label": "Option C" },
        { "optionId": "d", "label": "Option D" }
      ],
      "correctOptionId": "a",
      "explanation": "Short rationale explaining why option a is correct",
      "timeLimitSec": ${safeTime},
      "basePoints": ${safePoints}
    }`;

    return [
      `Generate ${safeCount} original competition-grade ${aiQuestionType === 'MULTIPLE_CHOICE' ? 'multiple-choice (4 options a-d)' : 'exact-match short-answer'} questions for the RGUKT Ongole NIMBUS arena.`,
      `Topic: ${aiTopic.trim() || 'Computer Science'}`,
      `Requirements:`,
      `- Return ONLY raw valid JSON (no markdown commentary before or after).`,
      `- Use unique questionId values matching ^[a-zA-Z0-9_-]{4,64}$ (e.g., q_001, q_002, ...).`,
      `- Set timeLimitSec = ${safeTime} and basePoints = ${safePoints}.`,
      `- ${aiQuestionType === 'MULTIPLE_CHOICE' ? 'Use MULTIPLE_CHOICE with optionId a, b, c, d and exactly one valid correctOptionId.' : 'Provide acceptedAnswers array for whitespace/case-insensitive exact matching.'}`,
      `- Avoid duplicate prompts, ambiguous answers, or difficulty labels.`,
      ``,
      `Strict JSON schema:`,
      `{`,
      `  "title": "${aiTopic.trim() || 'NIMBUS Pack'} (${safeCount}Q)",`,
      `  "topic": "${aiTopic.trim() || 'General'}",`,
      `  "questions": [`,
      exampleQuestion,
      `  ]`,
      `}`,
    ].join('\n');
  }, [aiTopic, aiCount, aiTimeSec, aiBasePoints, aiQuestionType]);

  async function stagePastedJson(): Promise<void> {
    setImportError('');
    setStagedImport(null);
    const trimmed = pastedJsonText.trim();
    if (!trimmed) {
      setImportError('Paste JSON generated by an AI assistant or question author first.');
      return;
    }
    setImportBusy(true);
    try {
      const staged = await stageQuestionFileImport({
        fileName: 'ai-generated-pack.json',
        textContent: trimmed,
        existingQuestions: questions,
      });
      setStagedImport(staged);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Invalid JSON payload.');
    } finally {
      setImportBusy(false);
    }
  }

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync saved question packs with QuestionBank Durable Object when admin token is active
  useEffect(() => {
    if (!apiClient) {
      setCloudSynced(false);
      return;
    }
    let cancelled = false;
    void apiClient
      .listQuestionPacks()
      .then((res) => {
        if (cancelled) return;
        setCloudSynced(true);
        setServerPackIds(new Set(res.packs.map((p) => p.packId)));
        if (res.packs.length > 0) {
          const byId = new Map<string, LocalQuestionPack>();
          for (const p of res.packs) byId.set(p.packId, p);
          for (const local of readStoredQuestionPacks()) {
            if (!byId.has(local.packId)) byId.set(local.packId, local);
          }
          const merged = [...byId.values()].sort((a, b) =>
            b.updatedAtIso.localeCompare(a.updatedAtIso),
          );
          setPacks(merged);
          writeStoredQuestionPacks(merged);
          onPacksChanged?.(merged);
        }
      })
      .catch(() => {
        if (!cancelled) setCloudSynced(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiClient, onPacksChanged]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ title, topic, questions }));
    } catch {
      // Ignore storage quota errors during draft auto-save.
    }
  }, [title, topic, questions]);

  const activePack = useMemo(
    () => packs.find((p) => p.packId === activePackId) ?? null,
    [packs, activePackId],
  );

  const packTopicCounts = useMemo(() => {
    const counts = new Map<string, { packs: number; questions: number }>();
    for (const p of packs) {
      const key = p.topic.trim() || 'General';
      const entry = counts.get(key) ?? { packs: 0, questions: 0 };
      entry.packs += 1;
      entry.questions += p.questions.length;
      counts.set(key, entry);
    }
    return [...counts.entries()].sort((a, b) => b[1].questions - a[1].questions);
  }, [packs]);

  const filteredPacks = useMemo(() => {
    const q = packQuery.trim().toLowerCase();
    return packs.filter((p) => {
      if (packTopicFilter !== 'ALL' && (p.topic.trim() || 'General') !== packTopicFilter) {
        return false;
      }
      if (packCountFilter === '1-5' && p.questions.length > 5) return false;
      if (packCountFilter === '6-15' && (p.questions.length < 6 || p.questions.length > 15)) {
        return false;
      }
      if (packCountFilter === '16+' && p.questions.length < 16) return false;
      if (!q) return true;
      return p.title.toLowerCase().includes(q) || p.topic.toLowerCase().includes(q);
    });
  }, [packs, packQuery, packTopicFilter, packCountFilter]);

  const validQuestionCount = useMemo(
    () => questions.filter((q) => isQuestionEntryValid(q)).length,
    [questions],
  );

  const activePackTopicCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const fallbackTopic = topic.trim() || 'General';
    for (const q of questions) {
      const t = q.topic?.trim() || fallbackTopic;
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [questions, topic]);

  const timerCounts = useMemo(() => {
    let t60 = 0;
    let t120 = 0;
    let tCustom = 0;
    for (const q of questions) {
      if (q.timeLimitSec === 60) t60 += 1;
      else if (q.timeLimitSec === 120) t120 += 1;
      else tCustom += 1;
    }
    return { t60, t120, tCustom };
  }, [questions]);

  const filteredQuestionEntries = useMemo(() => {
    const qLower = questionQuery.trim().toLowerCase();
    const fallbackTopic = topic.trim() || 'General';
    return questions
      .map((item, originalIndex) => ({ item, originalIndex }))
      .filter(({ item }) => {
        if (timeFilter === '60' && item.timeLimitSec !== 60) return false;
        if (timeFilter === '120' && item.timeLimitSec !== 120) return false;
        if (timeFilter === 'CUSTOM' && (item.timeLimitSec === 60 || item.timeLimitSec === 120)) {
          return false;
        }
        const itemTopic = item.topic?.trim() || fallbackTopic;
        if (questionTopicFilter !== 'ALL' && itemTopic !== questionTopicFilter) {
          return false;
        }
        if (!qLower) return true;
        return (
          item.prompt.toLowerCase().includes(qLower) ||
          item.questionId.toLowerCase().includes(qLower) ||
          itemTopic.toLowerCase().includes(qLower) ||
          item.options.some((o) => o.label.toLowerCase().includes(qLower))
        );
      });
  }, [questions, questionQuery, questionTopicFilter, timeFilter, topic]);

  function persistPacks(next: LocalQuestionPack[]): void {
    setPacks(next);
    writeStoredQuestionPacks(next);
    onPacksChanged?.(next);
  }

  function selectPack(pack: LocalQuestionPack): void {
    setActivePackId(pack.packId);
    setTitle(pack.title);
    setTopic(pack.topic);
    setQuestions(pack.questions.map((q) => ({ ...q, options: q.options.map((o) => ({ ...o })) })));
    setValidationErrors([]);
    setNotice('');
    setPreviewIndex(0);
    setSubView('editor');
  }

  function createNewPack(): void {
    setActivePackId(null);
    setTitle('Untitled Question Pack');
    setTopic('General');
    setQuestions([createBlankQuestion(0)]);
    setValidationErrors([]);
    setNotice('Created a fresh draft pack. Add questions and click Save Pack.');
    setSubView('editor');
  }

  function loadStarterPack(): void {
    setActivePackId(null);
    setTitle('NIMBUS Buildathon Starter Pack');
    setTopic('Systems & Engineering');
    setQuestions(
      STARTER_QUESTIONS.map((q, idx) => ({
        ...q,
        questionId: `starter_${idx + 1}_${makeId().slice(0, 6)}`,
        orderIndex: idx,
        options: q.options.map((o) => ({ ...o })),
      })),
    );
    setValidationErrors([]);
    setNotice('Loaded 4 competition-ready starter questions. Save the pack to store it in your library.');
    setSubView('editor');
  }

  function duplicatePack(pack: LocalQuestionPack): void {
    const copy: LocalQuestionPack = {
      packId: `pack_${makeId()}`,
      title: `${pack.title} (Copy)`,
      topic: pack.topic,
      updatedAtIso: new Date().toISOString(),
      questions: pack.questions.map((q, idx) => ({
        ...q,
        questionId: `q_${makeId().slice(0, 10)}`,
        orderIndex: idx,
        options: q.options.map((o) => ({ ...o })),
      })),
    };
    const next = [copy, ...packs];
    persistPacks(next);
    selectPack(copy);
    void apiClient
      .upsertQuestionPack(copy)
      .then(() => {
        setServerPackIds((prev) => new Set([...prev, copy.packId]));
      })
      .catch(() => undefined);
    setNotice(`Duplicated "${pack.title}" into a new saved pack.`);
  }

  async function deletePack(packId: string): Promise<void> {
    // Persist the deletion remotely before changing local state. A failed request must
    // not leave the UI claiming that a server-backed pack was deleted.
    if (apiClient && serverPackIds.has(packId)) {
      try {
        await apiClient.deleteQuestionPack(packId);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown server error';
        setNotice(`Could not delete question pack: ${message}`);
        return;
      }
    }

    setConfirmDeletePackId(null);
    setServerPackIds((prev) => {
      const nextSet = new Set(prev);
      nextSet.delete(packId);
      return nextSet;
    });
    const next = packs.filter((p) => p.packId !== packId);
    persistPacks(next);
    if (activePackId === packId) {
      if (next[0]) {
        selectPack(next[0]);
      } else {
        createNewPack();
      }
    }
    setNotice('Deleted question pack from Question Bank.');
  }

  function updateQuestion(index: number, patch: Partial<MatchQuestionInput>): void {
    setQuestions((current) =>
      current.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }

  function updateOption(questionIndex: number, optionIndex: number, label: string): void {
    setQuestions((current) =>
      current.map((item, i) =>
        i === questionIndex
          ? {
              ...item,
              options: item.options.map((opt, j) => (j === optionIndex ? { ...opt, label } : opt)),
            }
          : item,
      ),
    );
  }

  function addOption(questionIndex: number): void {
    setQuestions((current) =>
      current.map((item, i) => {
        if (i !== questionIndex || item.options.length >= 8) return item;
        const used = new Set(item.options.map((o) => o.optionId));
        const nextKey = OPTION_LETTERS.find((letter) => !used.has(letter));
        if (!nextKey) return item;
        return {
          ...item,
          options: [...item.options, { optionId: nextKey, label: '' }],
        };
      }),
    );
  }

  function removeOption(questionIndex: number, optionIndex: number): void {
    setQuestions((current) =>
      current.map((item, i) => {
        if (i !== questionIndex || item.options.length <= 2) return item;
        const removed = item.options[optionIndex];
        const nextOptions = item.options.filter((_, j) => j !== optionIndex);
        return {
          ...item,
          options: nextOptions,
          correctOptionId:
            item.correctOptionId === removed?.optionId
              ? nextOptions[0]?.optionId ?? 'a'
              : item.correctOptionId,
        };
      }),
    );
  }

  function duplicateQuestion(index: number): void {
    if (questions.length >= 500) return;
    setQuestions((current) => {
      const source = current[index];
      if (!source) return current;
      const clone: MatchQuestionInput = {
        ...source,
        questionId: `q_${makeId().slice(0, 10)}`,
        options: source.options.map((o) => ({ ...o })),
      };
      const next = [...current];
      next.splice(index + 1, 0, clone);
      return next.map((q, idx) => ({ ...q, orderIndex: idx }));
    });
    setNotice(`Duplicated Question #${index + 1}.`);
  }

  function moveQuestion(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= questions.length) return;
    setQuestions((current) => {
      const next = [...current];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next.map((q, idx) => ({ ...q, orderIndex: idx }));
    });
  }

  function removeQuestion(index: number): void {
    if (questions.length <= 1) return;
    setQuestions((current) =>
      current.filter((_, i) => i !== index).map((q, idx) => ({ ...q, orderIndex: idx })),
    );
  }

  function validateAndSavePack(): LocalQuestionPack | null {
    const trimmedTitle = title.trim();
    const errors: string[] = [];
    if (!trimmedTitle) {
      errors.push('Pack title is required.');
    }

    const normalized = questions.map((q, index) => {
      const qType: QuestionType = q.questionType ?? 'MULTIPLE_CHOICE';
      const acceptedAnswers =
        qType === 'EXACT_MATCH'
          ? (q.acceptedAnswers && q.acceptedAnswers.length > 0
              ? q.acceptedAnswers
              : [q.correctOptionId]
            )
              .map((a) => a.trim())
              .filter(Boolean)
          : undefined;
      return {
        ...q,
        orderIndex: index,
        questionType: qType,
        ...(q.topic?.trim() ? { topic: q.topic.trim() } : {}),
        questionId: q.questionId.trim(),
        prompt: q.prompt.trim(),
        explanation: q.explanation.trim(),
        options:
          qType === 'EXACT_MATCH'
            ? []
            : q.options.map((o) => ({
                optionId: o.optionId.trim(),
                label: o.label.trim(),
              })),
        correctOptionId:
          qType === 'EXACT_MATCH'
            ? (acceptedAnswers?.[0] ?? q.correctOptionId.trim())
            : q.correctOptionId.trim(),
        ...(acceptedAnswers ? { acceptedAnswers } : {}),
      };
    });

    const seenIds = new Set<string>();
    normalized.forEach((q, idx) => {
      const result = MatchQuestionSchema.safeParse(q);
      if (!result.success) {
        for (const issue of result.error.issues) {
          errors.push(`Question ${idx + 1}: ${issue.path.join('.') || 'field'} — ${issue.message}`);
        }
      } else {
        if (seenIds.has(q.questionId)) {
          errors.push(`Question ${idx + 1}: Duplicate questionId "${q.questionId}".`);
        }
        seenIds.add(q.questionId);
      }
    });

    setValidationErrors(errors);
    if (errors.length > 0) {
      setNotice('');
      return null;
    }

    const savedPack: LocalQuestionPack = {
      packId: activePackId ?? `pack_${makeId()}`,
      title: trimmedTitle,
      topic: topic.trim() || 'General',
      updatedAtIso: new Date().toISOString(),
      questions: normalized,
    };

    const next = [savedPack, ...packs.filter((p) => p.packId !== savedPack.packId)];
    persistPacks(next);
    setActivePackId(savedPack.packId);
    setQuestions(normalized);
    if (apiClient) {
      setNotice(`Saving "${savedPack.title}" (${normalized.length} validated questions) to Worker QuestionBank…`);
      void apiClient
        .upsertQuestionPack(savedPack)
        .then(() => {
          setCloudSynced(true);
          setServerPackIds((prev) => new Set([...prev, savedPack.packId]));
          setNotice(
            `Saved "${savedPack.title}" (${normalized.length} validated questions) to browser & Worker QuestionBank.`,
          );
        })
        .catch(() => {
          setNotice(
            `Saved "${savedPack.title}" (${normalized.length} validated questions) locally.`,
          );
        });
    } else {
      setNotice(`Saved "${savedPack.title}" (${normalized.length} validated questions).`);
    }
    return savedPack;
  }

  function exportJson(): void {
    const payload = {
      format: 'NIMBUS_QUESTION_PACK_V1',
      pack: {
        packId: activePackId ?? `pack_${makeId()}`,
        title: title.trim() || 'NIMBUS Pack',
        topic: topic.trim() || 'General',
        updatedAtIso: new Date().toISOString(),
        questions,
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    triggerDownload(blob, `${slugify(title)}.json`);
  }

  function exportCsv(): void {
    const csv = serializeQuestionsToCsv(questions);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    triggerDownload(blob, `${slugify(title)}.csv`);
  }

  function exportXlsx(): void {
    const bytes = serializeQuestionsToXlsx(questions);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    triggerDownload(blob, `${slugify(title)}.xlsx`);
  }

  function downloadTemplate(format: 'csv' | 'xlsx'): void {
    if (format === 'csv') {
      const csv = serializeQuestionsToCsv(STARTER_QUESTIONS);
      triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'nimbus-question-template.csv');
    } else {
      const bytes = serializeQuestionsToXlsx(STARTER_QUESTIONS);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      triggerDownload(
        new Blob([copy], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        'nimbus-question-template.xlsx',
      );
    }
  }

  async function processImportFile(file: File): Promise<void> {
    setImportError('');
    setStagedImport(null);
    if (file.size > 4 * 1024 * 1024) {
      setImportError('File exceeds 4 MB limit.');
      return;
    }

    setImportBusy(true);
    try {
      const lower = file.name.toLowerCase();
      const staged = lower.endsWith('.xlsx')
        ? await stageQuestionFileImport({
            fileName: file.name,
            arrayBuffer: await file.arrayBuffer(),
            existingQuestions: questions,
          })
        : await stageQuestionFileImport({
            fileName: file.name,
            textContent: await file.text(),
            existingQuestions: questions,
          });
      setStagedImport(staged);
      setSubView('import');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Unable to stage file for import.');
    } finally {
      setImportBusy(false);
    }
  }

  async function onFileSelected(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await processImportFile(file);
  }

  async function onDropFile(event: DragEvent<HTMLDivElement>): Promise<void> {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    await processImportFile(file);
  }

  function commitStagedImport(mode: 'append' | 'replace'): void {
    if (!stagedImport) return;
    const duplicatesToInclude = includeDuplicates
      ? stagedImport.duplicateRows
          .filter((row): row is typeof row & { question: MatchQuestionInput } => Boolean(row.question))
          .map((row) => ({
            ...row.question,
            questionId: `q_${makeId().slice(0, 10)}`,
          }))
      : [];

    const incoming = [...stagedImport.validQuestions, ...duplicatesToInclude];
    if (incoming.length === 0) {
      setImportError('No importable valid questions selected.');
      return;
    }

    if (mode === 'replace') {
      const nextList = incoming.slice(0, 500).map((q, idx) => ({ ...q, orderIndex: idx }));
      setQuestions(nextList);
      if (stagedImport.detectedTitle) setTitle(stagedImport.detectedTitle);
      if (stagedImport.detectedTopic) setTopic(stagedImport.detectedTopic);
      setActivePackId(null);
      setNotice(
        `Replaced draft with ${nextList.length} validated questions from ${stagedImport.format.toUpperCase()}. Save pack to persist.`,
      );
    } else {
      setQuestions((current) => {
        const merged = [...current, ...incoming].slice(0, 500);
        return merged.map((q, idx) => ({ ...q, orderIndex: idx }));
      });
      setNotice(
        `Appended ${incoming.length} validated questions from ${stagedImport.format.toUpperCase()}. Save pack to persist.`,
      );
    }

    setStagedImport(null);
    setImportError('');
    setSubView('editor');
  }

  const previewQuestion = questions[Math.min(previewIndex, Math.max(0, questions.length - 1))] ?? null;

  return (
    <div className="grid gap-6 lg:grid-cols-[290px_1fr]">
      {/* Left Sidebar: Saved Packs */}
      <aside className="surface-panel flex flex-col rounded-3xl p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="font-display text-base font-bold text-white">Question Packs</h2>
              {cloudSynced && (
                <span
                  title="Synced with Worker QuestionBank Durable Object"
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                >
                  <Cloud className="h-3 w-3" /> Synced
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 tabular-nums">{packs.length} saved</p>
          </div>
          <Button
            size="sm"
            variant="primary"
            onClick={createNewPack}
            leftIcon={<FolderPlus className="h-3.5 w-3.5" />}
          >
            New
          </Button>
        </div>

        <div className="relative mt-4">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            value={packQuery}
            onChange={(e) => setPackQuery(e.target.value)}
            placeholder="Filter packs…"
            aria-label="Filter saved question packs"
            className="w-full rounded-xl border border-slate-700/80 bg-[#080d1d] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400"
          />
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-2">
          <select
            aria-label="Filter packs by topic"
            value={packTopicFilter}
            onChange={(e) => setPackTopicFilter(e.target.value)}
            className="rounded-xl border border-slate-700/80 bg-[#080d1d] px-2.5 py-1.5 text-[11px] text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="ALL">All topics</option>
            {packTopicCounts.map(([t, info]) => (
              <option key={t} value={t}>
                {t} ({info.questions})
              </option>
            ))}
          </select>
          <select
            aria-label="Filter packs by question count"
            value={packCountFilter}
            onChange={(e) =>
              setPackCountFilter(e.target.value as 'ALL' | '1-5' | '6-15' | '16+')
            }
            className="rounded-xl border border-slate-700/80 bg-[#080d1d] px-2.5 py-1.5 text-[11px] text-slate-200 outline-none focus:border-cyan-400"
          >
            <option value="ALL">Any count</option>
            <option value="1-5">1–5 Qs</option>
            <option value="6-15">6–15 Qs</option>
            <option value="16+">16+ Qs</option>
          </select>
        </div>

        <div className="mt-3 max-h-[420px] space-y-2 overflow-y-auto pr-0.5">
          {filteredPacks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-4 text-center">
              <p className="text-xs text-slate-400">
                {packs.length === 0
                  ? 'No saved question packs yet.'
                  : 'No packs match your filter.'}
              </p>
              {packs.length === 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="mt-3"
                  onClick={loadStarterPack}
                  leftIcon={<Sparkles className="h-3.5 w-3.5" />}
                >
                  Load starter pack
                </Button>
              )}
            </div>
          ) : (
            filteredPacks.map((pack) => {
              const isSelected = pack.packId === activePackId;
              return (
                <div
                  key={pack.packId}
                  className={[
                    'rounded-2xl border p-3 transition-colors',
                    isSelected
                      ? 'border-cyan-400/50 bg-cyan-500/10'
                      : 'border-slate-800/90 bg-slate-900/40 hover:border-slate-700',
                  ].join(' ')}
                >
                  <button
                    type="button"
                    onClick={() => selectPack(pack)}
                    className="w-full text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-white">{pack.title}</p>
                      <span
                        className={[
                          'shrink-0 font-mono text-[10px] font-medium',
                          serverPackIds.has(pack.packId) ? 'text-emerald-300' : 'text-amber-300',
                        ].join(' ')}
                      >
                        {serverPackIds.has(pack.packId) ? 'Server' : 'Local'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400 tabular-nums">
                      {pack.topic} · {pack.questions.length}{' '}
                      {pack.questions.length === 1 ? 'question' : 'questions'}
                    </p>
                  </button>
                  <div className="mt-2.5 flex items-center gap-2 border-t border-slate-800/70 pt-2">
                    <button
                      type="button"
                      onClick={() => duplicatePack(pack)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-cyan-200"
                    >
                      <Copy className="h-3 w-3" /> Duplicate
                    </button>
                    {onUsePackInMatch && (
                      <button
                        type="button"
                        onClick={() => onUsePackInMatch(pack)}
                        className="ml-auto text-[11px] font-semibold text-cyan-300 hover:text-cyan-200"
                      >
                        Use in match →
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="mt-4 rounded-2xl border border-slate-800 bg-[#070b18] p-3.5 text-[11px] leading-relaxed text-slate-400">
          <p className="font-semibold text-slate-300">
            {cloudSynced ? 'Worker QuestionBank synced' : 'Browser-local library'}
          </p>
          <p className="mt-1">
            {cloudSynced
              ? 'Packs persist in Cloudflare Worker QuestionBank SQLite and sync across admin sessions. Export JSON, CSV, or XLSX anytime.'
              : 'Packs save to this device until synced with Worker QuestionBank. Export JSON, CSV, or XLSX to share packs across admin laptops.'}
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <section className="surface-panel min-w-0 rounded-3xl p-5 sm:p-6">
        {/* Top Action Bar & Sub-tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
          <div className="inline-flex rounded-xl border border-slate-800 bg-[#070b18] p-1">
            {(
              [
                { id: 'editor', label: 'Question Editor', icon: FileText },
                { id: 'import', label: 'Import Studio', icon: Upload },
                { id: 'preview', label: 'Student Preview', icon: Eye },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubView(id)}
                className={[
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors',
                  subView === id
                    ? 'bg-cyan-500/18 text-cyan-100'
                    : 'text-slate-400 hover:text-slate-200',
                ].join(' ')}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={exportJson}
              leftIcon={<Download className="h-3.5 w-3.5" />}
            >
              JSON
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={exportCsv}
              leftIcon={<Download className="h-3.5 w-3.5" />}
            >
              CSV
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={exportXlsx}
              leftIcon={<FileSpreadsheet className="h-3.5 w-3.5" />}
            >
              XLSX
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => void validateAndSavePack()}
              leftIcon={<Save className="h-3.5 w-3.5" />}
            >
              Save Pack
            </Button>
          </div>
        </div>

        {/* Notices & Errors */}
        {notice && (
          <div
            role="status"
            className="mt-4 flex items-center gap-2 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-100"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
            <span>{notice}</span>
          </div>
        )}

        {validationErrors.length > 0 && (
          <div
            role="alert"
            className="mt-4 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-100"
          >
            <p className="font-semibold text-rose-200">
              Fix {validationErrors.length} validation issue{validationErrors.length === 1 ? '' : 's'}:
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-rose-100/90">
              {validationErrors.slice(0, 20).map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
        )}

        {/* SUB-VIEW 1: EDITOR */}
        {subView === 'editor' && (
          <div className="mt-5 space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Pack title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
                placeholder="e.g. Buildathon 2.0 CS Finals"
              />
              <Input
                label="Topic / Subject"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                maxLength={80}
                placeholder="e.g. Distributed Systems"
              />
            </div>

            {/* Filter & Summary Bar */}
            <div className="space-y-3 rounded-2xl border border-slate-800/80 bg-[#080d1d] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-1 flex-wrap items-center gap-2.5">
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                    <input
                      type="search"
                      value={questionQuery}
                      onChange={(e) => setQuestionQuery(e.target.value)}
                      placeholder="Search prompts, options, or IDs…"
                      aria-label="Search questions"
                      className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                    />
                  </div>
                  <select
                    aria-label="Filter questions by topic"
                    value={questionTopicFilter}
                    onChange={(e) => setQuestionTopicFilter(e.target.value)}
                    className="rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
                  >
                    <option value="ALL">All topics ({questions.length})</option>
                    {activePackTopicCounts.map(([t, cnt]) => (
                      <option key={t} value={t}>
                        {t} ({cnt})
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter by time limit"
                    value={timeFilter}
                    onChange={(e) => setTimeFilter(e.target.value as 'ALL' | '60' | '120' | 'CUSTOM')}
                    className="rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400"
                  >
                    <option value="ALL">All timers ({questions.length})</option>
                    <option value="60">60s official ({timerCounts.t60})</option>
                    <option value="120">120s official ({timerCounts.t120})</option>
                    <option value="CUSTOM">Custom timers ({timerCounts.tCustom})</option>
                  </select>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs text-slate-400 tabular-nums">
                    {validQuestionCount}/{questions.length} valid
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={questions.length >= 500}
                    onClick={() =>
                      setQuestions((current) => [...current, createBlankQuestion(current.length)])
                    }
                    leftIcon={<Plus className="h-3.5 w-3.5" />}
                  >
                    Add Question
                  </Button>
                </div>
              </div>

              {/* Topic-wise & Timer-wise question counts */}
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2.5 text-[11px] tabular-nums">
                <span className="text-slate-500">Timers:</span>
                <button
                  type="button"
                  onClick={() => setTimeFilter((f) => (f === '60' ? 'ALL' : '60'))}
                  className={`rounded-lg border px-2 py-0.5 ${
                    timeFilter === '60'
                      ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                      : 'border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  60s: {timerCounts.t60}
                </button>
                <button
                  type="button"
                  onClick={() => setTimeFilter((f) => (f === '120' ? 'ALL' : '120'))}
                  className={`rounded-lg border px-2 py-0.5 ${
                    timeFilter === '120'
                      ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                      : 'border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  120s: {timerCounts.t120}
                </button>
                <button
                  type="button"
                  onClick={() => setTimeFilter((f) => (f === 'CUSTOM' ? 'ALL' : 'CUSTOM'))}
                  className={`rounded-lg border px-2 py-0.5 ${
                    timeFilter === 'CUSTOM'
                      ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                      : 'border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Custom: {timerCounts.tCustom}
                </button>
                <span className="ml-2 text-slate-500">Topics:</span>
                {activePackTopicCounts.map(([t, cnt]) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setQuestionTopicFilter((f) => (f === t ? 'ALL' : t))}
                    className={`rounded-lg border px-2 py-0.5 ${
                      questionTopicFilter === t
                        ? 'border-violet-400/50 bg-violet-500/15 text-violet-200'
                        : 'border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t}: {cnt}
                  </button>
                ))}
              </div>
            </div>

            {/* Question List */}
            <div className="space-y-4">
              {filteredQuestionEntries.map(({ item: q, originalIndex }) => {
                const isQuestionValid = isQuestionEntryValid(q);
                const qType: QuestionType = q.questionType ?? 'MULTIPLE_CHOICE';

                return (
                  <article
                    key={q.questionId}
                    className="rounded-2xl border border-slate-800/90 bg-[#080d1c] p-4 sm:p-5"
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-xs font-bold text-cyan-200 tabular-nums">
                          Question #{originalIndex + 1}
                        </span>
                        <span
                          className={`text-[11px] font-medium ${isQuestionValid ? 'text-emerald-300' : 'text-amber-300'}`}
                        >
                          {isQuestionValid ? 'Valid' : 'Needs completion'}
                        </span>
                        <span className="hidden font-mono text-[11px] text-slate-500 sm:inline">
                          {q.questionId}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPreviewIndex(originalIndex);
                            setSubView('preview');
                          }}
                          className="rounded-lg border border-slate-800 px-2 py-1 text-[11px] font-medium text-slate-300 hover:border-cyan-400/40 hover:text-cyan-200"
                          title="Preview question"
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => duplicateQuestion(originalIndex)}
                          className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:border-slate-700 hover:text-white"
                          title="Duplicate question"
                          aria-label={`Duplicate question ${originalIndex + 1}`}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveQuestion(originalIndex, -1)}
                          disabled={originalIndex === 0}
                          className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:border-slate-700 hover:text-white disabled:opacity-30"
                          title="Move up"
                          aria-label={`Move question ${originalIndex + 1} up`}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveQuestion(originalIndex, 1)}
                          disabled={originalIndex === questions.length - 1}
                          className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:border-slate-700 hover:text-white disabled:opacity-30"
                          title="Move down"
                          aria-label={`Move question ${originalIndex + 1} down`}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeQuestion(originalIndex)}
                          disabled={questions.length <= 1}
                          className="rounded-lg border border-rose-500/25 p-1.5 text-rose-300 hover:bg-rose-500/15 disabled:opacity-30"
                          title="Remove question"
                          aria-label={`Remove question ${originalIndex + 1}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Prompt
                    </label>
                    <textarea
                      value={q.prompt}
                      onChange={(e) => updateQuestion(originalIndex, { prompt: e.target.value })}
                      rows={2}
                      maxLength={4000}
                      placeholder="Enter the competition question prompt…"
                      className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 p-3 text-sm text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                    />

                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-400">
                          Question type
                        </label>
                        <select
                          value={qType}
                          onChange={(e) => {
                            const nextType = e.target.value as QuestionType;
                            if (nextType === 'EXACT_MATCH') {
                              updateQuestion(originalIndex, {
                                questionType: 'EXACT_MATCH',
                                options: [],
                                correctOptionId:
                                  q.acceptedAnswers?.[0] ??
                                  (q.options.some((o) => o.optionId === q.correctOptionId)
                                    ? ''
                                    : q.correctOptionId),
                                acceptedAnswers: q.acceptedAnswers ?? [],
                              });
                            } else {
                              const restoredOptions =
                                q.options.length >= 2
                                  ? q.options
                                  : [
                                      { optionId: 'a', label: '' },
                                      { optionId: 'b', label: '' },
                                      { optionId: 'c', label: '' },
                                      { optionId: 'd', label: '' },
                                    ];
                              updateQuestion(originalIndex, {
                                questionType: 'MULTIPLE_CHOICE',
                                options: restoredOptions,
                                correctOptionId: restoredOptions[0]?.optionId ?? 'a',
                                acceptedAnswers: undefined,
                              });
                            }
                          }}
                          className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
                        >
                          <option value="MULTIPLE_CHOICE">Multiple Choice (2–8 options)</option>
                          <option value="EXACT_MATCH">Exact-Match Blank Answer</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-400">
                          Question topic (optional)
                        </label>
                        <input
                          value={q.topic ?? ''}
                          maxLength={80}
                          onChange={(e) =>
                            updateQuestion(originalIndex, { topic: e.target.value })
                          }
                          placeholder={`Defaults to "${topic || 'General'}"`}
                          className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                        />
                      </div>
                    </div>

                    {qType === 'MULTIPLE_CHOICE' ? (
                      <>
                        {/* Options Grid */}
                        <div className="mt-3.5 grid gap-3 sm:grid-cols-2">
                          {q.options.map((option, optIdx) => {
                            const isCorrect = option.optionId === q.correctOptionId;
                            return (
                              <div key={option.optionId} className="space-y-1">
                                <div className="flex items-center justify-between">
                                  <label className="text-[11px] font-semibold text-slate-300">
                                    Option {option.optionId.toUpperCase()}
                                    {isCorrect ? (
                                      <span className="ml-1.5 text-emerald-300">· Correct</span>
                                    ) : null}
                                  </label>
                                  {q.options.length > 2 && (
                                    <button
                                      type="button"
                                      onClick={() => removeOption(originalIndex, optIdx)}
                                      className="text-[10px] text-slate-500 hover:text-rose-300"
                                    >
                                      Remove
                                    </button>
                                  )}
                                </div>
                                <input
                                  value={option.label}
                                  maxLength={1000}
                                  onChange={(e) => updateOption(originalIndex, optIdx, e.target.value)}
                                  placeholder={`Answer choice ${option.optionId.toUpperCase()}`}
                                  className={[
                                    'w-full rounded-xl border bg-slate-950/90 px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400',
                                    isCorrect ? 'border-emerald-400/45' : 'border-slate-700/80',
                                  ].join(' ')}
                                />
                              </div>
                            );
                          })}
                        </div>

                        {q.options.length < 8 && (
                          <button
                            type="button"
                            onClick={() => addOption(originalIndex)}
                            className="mt-2.5 text-xs font-medium text-cyan-300 hover:text-cyan-200"
                          >
                            + Add another option ({q.options.length}/8)
                          </button>
                        )}
                      </>
                    ) : (
                      <div className="mt-3.5 space-y-3 rounded-2xl border border-cyan-400/20 bg-slate-950/75 p-3.5">
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-emerald-200">
                            Expected exact-match answer
                          </label>
                          <input
                            value={q.correctOptionId}
                            maxLength={256}
                            onChange={(e) => {
                              const primary = e.target.value;
                              const existingRest = (q.acceptedAnswers ?? []).slice(1);
                              updateQuestion(originalIndex, {
                                correctOptionId: primary,
                                acceptedAnswers: primary.trim()
                                  ? [primary, ...existingRest]
                                  : existingRest,
                              });
                            }}
                            placeholder="e.g. Consistent Hashing"
                            className="w-full rounded-xl border border-emerald-400/40 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-400">
                            Additional accepted aliases (optional, separated by |)
                          </label>
                          <input
                            value={(q.acceptedAnswers ?? []).slice(1).join(' | ')}
                            maxLength={512}
                            onChange={(e) => {
                              const aliases = e.target.value
                                .split('|')
                                .map((s) => s.trim())
                                .filter(Boolean);
                              const primary = q.correctOptionId.trim();
                              updateQuestion(originalIndex, {
                                acceptedAnswers: primary ? [primary, ...aliases] : aliases,
                              });
                            }}
                            placeholder="e.g. hash ring | consistent hash"
                            className="w-full rounded-xl border border-slate-700/80 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                          />
                          <p className="mt-1 text-[10px] text-slate-500">
                            Server normalizes extra whitespace and capitalization automatically during grading.
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Parameters row */}
                    <div className="mt-4 grid gap-3 sm:grid-cols-3">
                      {qType === 'MULTIPLE_CHOICE' && (
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-400">
                            Correct option
                          </label>
                          <select
                            value={q.correctOptionId}
                            onChange={(e) =>
                              updateQuestion(originalIndex, { correctOptionId: e.target.value })
                            }
                            className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
                          >
                            {q.options.map((o) => (
                              <option key={o.optionId} value={o.optionId}>
                                Option {o.optionId.toUpperCase()}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-400">
                          Time limit (sec)
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={5}
                            max={3600}
                            value={q.timeLimitSec}
                            onChange={(e) =>
                              updateQuestion(originalIndex, {
                                timeLimitSec: Math.max(5, Number(e.target.value) || 60),
                              })
                            }
                            className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white tabular-nums outline-none focus:border-cyan-400"
                          />
                          <button
                            type="button"
                            onClick={() => updateQuestion(originalIndex, { timeLimitSec: 60 })}
                            className="rounded-lg border border-slate-700/80 px-2 py-2 font-mono text-[11px] text-slate-300 hover:border-cyan-400/50"
                          >
                            60s
                          </button>
                          <button
                            type="button"
                            onClick={() => updateQuestion(originalIndex, { timeLimitSec: 120 })}
                            className="rounded-lg border border-slate-700/80 px-2 py-2 font-mono text-[11px] text-slate-300 hover:border-cyan-400/50"
                          >
                            120s
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-400">
                          Base points
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          value={q.basePoints}
                          onChange={(e) =>
                            updateQuestion(originalIndex, {
                              basePoints: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 font-mono text-xs text-white tabular-nums outline-none focus:border-cyan-400"
                        />
                      </div>
                    </div>

                    <div className="mt-3">
                      <label className="mb-1 block text-[11px] font-medium text-slate-400">
                        Explanation (optional)
                      </label>
                      <textarea
                        value={q.explanation}
                        onChange={(e) =>
                          updateQuestion(originalIndex, { explanation: e.target.value })
                        }
                        rows={2}
                        maxLength={4000}
                        placeholder="Short rationale explaining the correct option…"
                        className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 p-2.5 text-xs text-slate-200 placeholder:text-slate-500 outline-none focus:border-cyan-400"
                      />
                    </div>
                  </article>
                );
              })}

              {filteredQuestionEntries.length === 0 && (
                <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
                  No questions match your current search or timer filter.
                </div>
              )}
            </div>

            {/* Bottom Pack Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-4">
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  onClick={() => void validateAndSavePack()}
                  leftIcon={<Save className="h-4 w-4" />}
                >
                  Validate & Save Pack
                </Button>
                {onUsePackInMatch && (
                  <Button
                    variant="emerald"
                    onClick={() => {
                      const saved = validateAndSavePack();
                      if (saved) onUsePackInMatch(saved);
                    }}
                  >
                    Save & Use in Match
                  </Button>
                )}
              </div>

              {activePack && (
                confirmDeletePackId === activePack.packId ? (
                  <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5">
                    <span className="text-xs text-rose-100">Delete &ldquo;{activePack.title}&rdquo;?</span>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => void deletePack(activePack.packId)}
                    >
                      Confirm Delete
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmDeletePackId(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => setConfirmDeletePackId(activePack.packId)}
                    leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                  >
                    Delete Pack
                  </Button>
                )
              )}
            </div>
          </div>
        )}

        {/* SUB-VIEW 2: STAGED IMPORT STUDIO */}
        {subView === 'import' && (
          <div className="mt-5 space-y-5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={(e) => void onFileSelected(e)}
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => void onDropFile(e)}
              className={[
                'rounded-3xl border-2 border-dashed p-8 text-center transition-colors',
                dragActive
                  ? 'border-cyan-400 bg-cyan-500/10'
                  : 'border-slate-700/80 bg-[#080d1d]/80',
              ].join(' ')}
            >
              <Upload className="mx-auto h-9 w-9 text-cyan-300" />
              <h3 className="mt-3 font-display text-lg font-bold text-white">
                Stage JSON, CSV, or Excel (.xlsx) Questions
              </h3>
              <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-slate-400">
                Every row is validated against the NIMBUS competition schema before import. Invalid
                rows are flagged with exact diagnostics and never imported silently.
              </p>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <Button
                  variant="primary"
                  loading={importBusy}
                  onClick={() => fileInputRef.current?.click()}
                  leftIcon={<Upload className="h-4 w-4" />}
                >
                  Choose File
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => downloadTemplate('csv')}
                  leftIcon={<Download className="h-3.5 w-3.5" />}
                >
                  CSV Template
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => downloadTemplate('xlsx')}
                  leftIcon={<FileSpreadsheet className="h-3.5 w-3.5" />}
                >
                  Excel Template
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    triggerDownload(
                      new Blob(
                        [
                          JSON.stringify(
                            {
                              title: title || 'NIMBUS Question Pack',
                              topic: topic || 'Computer Science',
                              questions: STARTER_QUESTIONS,
                            },
                            null,
                            2,
                          ),
                        ],
                        { type: 'application/json' },
                      ),
                      'nimbus-question-template.json',
                    )
                  }
                  leftIcon={<Download className="h-3.5 w-3.5" />}
                >
                  JSON Template
                </Button>
              </div>
            </div>

            {/* External AI Question Generator Prompt Studio & Paste JSON */}
            <div className="grid gap-4 rounded-3xl border border-cyan-400/25 bg-[#070d1d] p-5 lg:grid-cols-2">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="flex items-center gap-2 font-display text-sm font-bold text-white">
                      <Sparkles className="h-4 w-4 text-cyan-300" />
                      AI Prompt Template (NIMBUS JSON Schema)
                    </h4>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Copy this strict prompt into ChatGPT, Gemini, or Claude to generate schema-validated NIMBUS questions.
                    </p>
                  </div>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <Input
                    label="Topic / Syllabus"
                    value={aiTopic}
                    onChange={(e) => setAiTopic(e.target.value)}
                    placeholder="e.g. Operating Systems"
                  />
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      Format
                    </label>
                    <select
                      value={aiQuestionType}
                      onChange={(e) =>
                        setAiQuestionType(e.target.value as 'MULTIPLE_CHOICE' | 'EXACT_MATCH')
                      }
                      className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
                    >
                      <option value="MULTIPLE_CHOICE">Multiple Choice (4 options a–d)</option>
                      <option value="EXACT_MATCH">Exact-Match Short Answer</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <Input
                    label="Questions"
                    type="number"
                    min={1}
                    max={100}
                    value={aiCount}
                    onChange={(e) => setAiCount(Number(e.target.value) || 10)}
                  />
                  <Input
                    label="Timer (sec)"
                    type="number"
                    min={5}
                    max={3600}
                    value={aiTimeSec}
                    onChange={(e) => setAiTimeSec(Number(e.target.value) || 60)}
                  />
                  <Input
                    label="Points"
                    type="number"
                    min={1}
                    max={10000}
                    value={aiBasePoints}
                    onChange={(e) => setAiBasePoints(Number(e.target.value) || 500)}
                  />
                </div>

                <pre className="max-h-44 overflow-auto rounded-2xl border border-slate-800 bg-[#050814] p-3 font-mono text-[11px] leading-relaxed text-slate-300">
                  {aiPromptTemplate}
                </pre>

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    leftIcon={<Copy className="h-3.5 w-3.5" />}
                    onClick={() => {
                      void navigator.clipboard?.writeText(aiPromptTemplate);
                      setAiCopied(true);
                      window.setTimeout(() => setAiCopied(false), 2000);
                    }}
                  >
                    {aiCopied ? 'Copied Prompt' : 'Copy AI Prompt'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    leftIcon={<Download className="h-3.5 w-3.5" />}
                    onClick={() =>
                      triggerDownload(
                        new Blob([aiPromptTemplate], { type: 'text/plain;charset=utf-8' }),
                        'nimbus-ai-question-prompt.txt',
                      )
                    }
                  >
                    Download Prompt (.txt)
                  </Button>
                </div>
              </div>

              <div className="flex flex-col justify-between space-y-3">
                <div>
                  <h4 className="font-display text-sm font-bold text-white">
                    Paste Generated JSON for Validation
                  </h4>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Paste JSON output directly from an AI assistant to stage, detect duplicates, and validate every field before saving.
                  </p>
                </div>

                <textarea
                  value={pastedJsonText}
                  onChange={(e) => setPastedJsonText(e.target.value)}
                  rows={10}
                  placeholder='{ "title": "...", "topic": "...", "questions": [ ... ] }'
                  className="w-full flex-1 rounded-2xl border border-slate-700/80 bg-[#050814] p-3 font-mono text-xs text-slate-200 placeholder:text-slate-600 outline-none focus:border-cyan-400"
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    loading={importBusy}
                    onClick={() => void stagePastedJson()}
                  >
                    Validate & Stage Pasted JSON
                  </Button>
                  {pastedJsonText && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setPastedJsonText('')}
                    >
                      Clear
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {importError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-100"
              >
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                <span>{importError}</span>
              </div>
            )}

            {stagedImport && (
              <div className="space-y-4 rounded-3xl border border-slate-800 bg-[#080d1c] p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="font-display text-base font-bold text-white">
                      Import Preview ({stagedImport.format.toUpperCase()})
                    </h4>
                    <p className="text-xs text-slate-400">
                      {stagedImport.detectedTitle ?? 'Uploaded file'} · {stagedImport.totalRows}{' '}
                      row{stagedImport.totalRows === 1 ? '' : 's'} analyzed
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums">
                    <span className="text-emerald-300">
                      {stagedImport.validQuestions.length} valid
                    </span>
                    <span className="text-amber-300">
                      {stagedImport.duplicateRows.length} duplicate
                    </span>
                    <span className="text-rose-300">
                      {stagedImport.invalidRows.length} invalid
                    </span>
                  </div>
                </div>

                {stagedImport.duplicateRows.length > 0 && (
                  <label className="flex items-center gap-2.5 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={includeDuplicates}
                      onChange={(e) => setIncludeDuplicates(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-cyan-400"
                    />
                    Include duplicate rows with fresh generated IDs (
                    {stagedImport.duplicateRows.length})
                  </label>
                )}

                <div className="max-h-72 overflow-y-auto rounded-2xl border border-slate-800">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-slate-950 text-[11px] text-slate-400">
                      <tr className="border-b border-slate-800">
                        <th className="px-3 py-2.5">Row</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5">Prompt Preview</th>
                        <th className="px-3 py-2.5">Diagnostics</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {stagedImport.rows.map((row) => (
                        <tr key={row.rowNumber} className="align-top">
                          <td className="px-3 py-2.5 font-mono text-slate-400 tabular-nums">
                            #{row.rowNumber}
                          </td>
                          <td className="px-3 py-2.5 font-semibold">
                            {row.status === 'valid' && (
                              <span className="text-emerald-300">Valid</span>
                            )}
                            {row.status === 'duplicate' && (
                              <span className="text-amber-300">Duplicate</span>
                            )}
                            {row.status === 'invalid' && (
                              <span className="text-rose-300">Invalid</span>
                            )}
                          </td>
                          <td className="max-w-[260px] truncate px-3 py-2.5 text-slate-200">
                            {row.rawPreview}
                          </td>
                          <td className="px-3 py-2.5 text-slate-400">
                            {row.status === 'valid' && 'Ready to import'}
                            {row.status === 'duplicate' && (row.duplicateReason ?? 'Duplicate')}
                            {row.status === 'invalid' && row.errors.join(' · ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <Button
                    variant="primary"
                    disabled={
                      stagedImport.validQuestions.length === 0 &&
                      (!includeDuplicates || stagedImport.duplicateRows.length === 0)
                    }
                    onClick={() => commitStagedImport('append')}
                  >
                    Confirm & Append Valid Questions
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={
                      stagedImport.validQuestions.length === 0 &&
                      (!includeDuplicates || stagedImport.duplicateRows.length === 0)
                    }
                    onClick={() => commitStagedImport('replace')}
                  >
                    Replace Current Pack
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setStagedImport(null)}
                  >
                    Discard Stage
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* SUB-VIEW 3: STUDENT PREVIEW */}
        {subView === 'preview' && previewQuestion && (
          <div className="mt-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={previewIndex <= 0}
                  onClick={() => setPreviewIndex((i) => Math.max(0, i - 1))}
                >
                  Previous
                </Button>
                <span className="font-mono text-xs text-slate-300 tabular-nums">
                  Question {previewIndex + 1} / {questions.length}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={previewIndex >= questions.length - 1}
                  onClick={() => setPreviewIndex((i) => Math.min(questions.length - 1, i + 1))}
                >
                  Next
                </Button>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={previewRevealAnswer}
                  onChange={(e) => setPreviewRevealAnswer(e.target.checked)}
                  className="h-4 w-4 accent-cyan-400"
                />
                Highlight answer key
              </label>
            </div>

            <div className="surface-stage rounded-3xl p-6 sm:p-8">
              <div className="flex items-center justify-between text-xs text-slate-400 tabular-nums">
                <span>Time limit: {previewQuestion.timeLimitSec}s</span>
                <span>Base points: {previewQuestion.basePoints} pts</span>
              </div>

              <h3 className="mt-4 font-display text-xl font-bold leading-snug text-white sm:text-2xl">
                {previewQuestion.prompt || 'Untitled question prompt'}
              </h3>

              {(previewQuestion.questionType ?? 'MULTIPLE_CHOICE') === 'EXACT_MATCH' ? (
                <div className="mt-6 space-y-3 rounded-2xl border border-slate-700/80 bg-slate-950/75 p-5">
                  <p className="text-xs font-medium text-slate-400">
                    Student blank-answer input preview
                  </p>
                  <input
                    type="text"
                    readOnly
                    value={previewRevealAnswer ? previewQuestion.correctOptionId : ''}
                    placeholder="Student types exact-match answer here…"
                    className="w-full rounded-xl border border-cyan-400/35 bg-[#070b18] px-4 py-3 text-sm text-white outline-none"
                  />
                  {previewRevealAnswer &&
                    previewQuestion.acceptedAnswers &&
                    previewQuestion.acceptedAnswers.length > 1 && (
                      <p className="text-xs text-emerald-300">
                        Accepted variants: {previewQuestion.acceptedAnswers.join(' · ')}
                      </p>
                    )}
                </div>
              ) : (
                <div className="mt-6 grid gap-3 sm:grid-cols-2">
                  {previewQuestion.options.map((opt) => {
                    const isCorrect = opt.optionId === previewQuestion.correctOptionId;
                    return (
                      <div
                        key={opt.optionId}
                        className={[
                          'answer-tile flex items-center gap-3.5 rounded-2xl p-4',
                          previewRevealAnswer && isCorrect ? 'answer-tile-correct' : '',
                        ].join(' ')}
                      >
                        <span
                          className={[
                            'grid h-9 w-9 shrink-0 place-items-center rounded-xl border font-mono text-xs font-bold uppercase',
                            previewRevealAnswer && isCorrect
                              ? 'border-emerald-300/60 bg-emerald-400/20 text-emerald-100'
                              : 'border-slate-700 bg-slate-900 text-slate-300',
                          ].join(' ')}
                        >
                          {opt.optionId}
                        </span>
                        <span className="text-sm font-medium text-slate-100">
                          {opt.label || '(Empty option)'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {previewRevealAnswer && previewQuestion.explanation && (
                <div className="mt-5 rounded-2xl border border-cyan-400/25 bg-cyan-500/8 p-4 text-xs leading-relaxed text-cyan-100">
                  <p className="font-semibold text-cyan-200">Explanation</p>
                  <p className="mt-1">{previewQuestion.explanation}</p>
                </div>
              )}

              {!isQuestionEntryValid(previewQuestion) && (
                <div className="mt-4 flex items-center gap-2 text-xs text-amber-300">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>This question still has incomplete fields in the editor.</span>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
