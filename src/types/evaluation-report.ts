import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import {
  evaluationOutputFromJSON,
  evaluationOutputToJSON,
  type EvaluationOutput,
  type SerializedEvaluationOutput,
} from './evaluation.js'

export interface EvaluationReportData {
  overallScore: number
  scores: number[]
  cases: Record<string, any>[]
  testPasses: boolean[]
  reasons?: string[]
  detailedResults?: EvaluationOutput[][]
  diagnoses?: (Record<string, unknown> | null)[]
  recommendations?: (string | null)[]
}

export class EvaluationReport {
  overallScore: number
  scores: number[]
  cases: Record<string, any>[]
  testPasses: boolean[]
  reasons: string[]
  detailedResults: EvaluationOutput[][]
  diagnoses: (Record<string, unknown> | null)[]
  recommendations: (string | null)[]

  constructor(data: EvaluationReportData) {
    this.overallScore = data.overallScore
    this.scores = data.scores
    this.cases = data.cases
    this.testPasses = data.testPasses
    this.reasons = data.reasons ?? []
    this.detailedResults = data.detailedResults ?? []
    this.diagnoses = data.diagnoses ?? []
    this.recommendations = data.recommendations ?? []
  }

  static flatten(reports: EvaluationReport[]): EvaluationReport {
    const scores: number[] = []
    const cases: Record<string, unknown>[] = []
    const testPasses: boolean[] = []
    const reasons: string[] = []
    const detailedResults: EvaluationOutput[][] = []
    const diagnoses: (Record<string, unknown> | null)[] = []
    const recommendations: (string | null)[] = []
    for (const report of reports) {
      report.cases.forEach((evaluationCase, index) => {
        cases.push({ ...evaluationCase })
        scores.push(report.scores[index] ?? 0)
        testPasses.push(report.testPasses[index] ?? false)
        reasons.push(report.reasons[index] ?? '')
        detailedResults.push(report.detailedResults[index] ?? [])
        diagnoses.push(report.diagnoses[index] ?? null)
        recommendations.push(report.recommendations[index] ?? null)
      })
    }
    return new EvaluationReport({
      overallScore: scores.length > 0 ? scores.reduce((sum, value) => sum + value, 0) / scores.length : 0,
      scores,
      cases,
      testPasses,
      reasons,
      detailedResults,
      diagnoses,
      recommendations,
    })
  }

  static formatInputForDisplay(value: unknown): string {
    if (typeof value === 'object' && value !== null && 'media' in value && 'instruction' in value) {
      const input = value as Record<string, any>
      const media = Array.isArray(input.media)
        ? `[${input.media.length} media item(s)]`
        : typeof input.media === 'object'
          ? '[1 media item]'
          : `[media: ${String(input.media).slice(0, 50)}${String(input.media).length > 50 ? '...' : ''}]`
      return [`instruction: ${String(input.instruction)}`, input.context && `context: ${String(input.context)}`, media]
        .filter(Boolean)
        .join(' | ')
    }
    return String(value)
  }

  display(
    options: {
      includeInput?: boolean
      includeActualOutput?: boolean
      includeExpectedOutput?: boolean
      includeExpectedTrajectory?: boolean
      includeActualTrajectory?: boolean
      includeActualInteractions?: boolean
      includeExpectedInteractions?: boolean
      includeMetadata?: boolean
      includeRecommendations?: boolean
    } = {},
  ): void {
    const rows = this.cases.map((evaluationCase, index) => {
      const row: Record<string, unknown> = {
        name: evaluationCase.name ?? `Test ${index + 1}`,
        ...(evaluationCase.evaluator && { evaluator: evaluationCase.evaluator }),
        score: (this.scores[index] ?? 0).toFixed(2),
        passed: this.testPasses[index] ?? false,
        reason: this.reasons[index] ?? '',
      }
      if (options.includeInput ?? true) row.input = EvaluationReport.formatInputForDisplay(evaluationCase.input)
      if (options.includeActualOutput) row.actualOutput = evaluationCase.actualOutput ?? evaluationCase.actual_output
      if (options.includeExpectedOutput)
        row.expectedOutput = evaluationCase.expectedOutput ?? evaluationCase.expected_output
      if (options.includeActualTrajectory)
        row.actualTrajectory = evaluationCase.actualTrajectory ?? evaluationCase.actual_trajectory
      if (options.includeExpectedTrajectory)
        row.expectedTrajectory = evaluationCase.expectedTrajectory ?? evaluationCase.expected_trajectory
      if (options.includeActualInteractions)
        row.actualInteractions = evaluationCase.actualInteractions ?? evaluationCase.actual_interactions
      if (options.includeExpectedInteractions)
        row.expectedInteractions = evaluationCase.expectedInteractions ?? evaluationCase.expected_interactions
      if (options.includeMetadata) row.metadata = evaluationCase.metadata
      if (options.includeRecommendations) row.recommendation = this.recommendations[index]
      return row
    })
    console.log(`Overall score: ${this.overallScore.toFixed(3)}`)
    console.table(rows)
  }

  runDisplay(options: Parameters<EvaluationReport['display']>[0] = {}): void {
    this.display(options)
  }

  toJSON(): Record<string, unknown> {
    return {
      overall_score: this.overallScore,
      scores: this.scores,
      cases: this.cases,
      test_passes: this.testPasses,
      reasons: this.reasons,
      detailed_results: this.detailedResults.map((outputs) => outputs.map(evaluationOutputToJSON)),
      diagnoses: this.diagnoses,
      recommendations: this.recommendations,
    }
  }

  static fromJSON(value: Record<string, any>): EvaluationReport {
    return new EvaluationReport({
      overallScore: value.overallScore ?? value.overall_score,
      scores: value.scores ?? [],
      cases: value.cases ?? [],
      testPasses: value.testPasses ?? value.test_passes ?? [],
      reasons: value.reasons ?? [],
      detailedResults: (value.detailedResults ?? value.detailed_results ?? []).map(
        (outputs: (EvaluationOutput | SerializedEvaluationOutput)[]) => outputs.map(evaluationOutputFromJSON),
      ),
      diagnoses: value.diagnoses ?? [],
      recommendations: value.recommendations ?? [],
    })
  }

  async toFile(path: string): Promise<string> {
    const outputPath = extname(path) ? path : `${path}.json`
    if (extname(outputPath) !== '.json') throw new TypeError(`Only .json format is supported: ${path}`)
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, JSON.stringify(this, null, 2), 'utf8')
    return outputPath
  }

  static async fromFile(path: string): Promise<EvaluationReport> {
    if (extname(path) !== '.json') throw new TypeError(`Only .json format is supported: ${path}`)
    return EvaluationReport.fromJSON(JSON.parse(await readFile(path, 'utf8')))
  }
}
