import type { EvaluationOutput } from '../types/evaluation.js'

/** A single row's payload in a {@link CollapsibleTableReportDisplay}. */
export interface CollapsibleItem {
  details: Record<string, unknown>
  detailedResults?: EvaluationOutput[]
  expanded: boolean
}

/**
 * Interactive console display for evaluation reports with expandable/collapsible test case details.
 *
 * This class provides a console interface for displaying evaluation results
 * with the ability to expand or collapse individual test cases to show or hide details.
 *
 * `items` should follow the structure:
 *   {
 *     "0": {
 *       details: { name, score, testPass, reason, ... },
 *       detailedResults: EvaluationOutput[],
 *       expanded: bool,
 *     }
 *   }
 */
export class CollapsibleTableReportDisplay {
  items: Record<string, CollapsibleItem>
  overallScore: number

  /**
   * Initialize the collapsible table display.
   *
   * @param items Dictionary of test cases with their details and expansion state
   * @param overallScore The overall evaluation score
   */
  constructor(items: Record<string, CollapsibleItem>, overallScore: number) {
    this.items = items
    this.overallScore = overallScore
  }

  /**
   * Display the evaluation report as a table with expandable/collapsible rows.
   */
  displayItems(): void {
    const keys = Object.keys(this.items)
    const passCount = keys.reduce((count, key) => count + (this.items[key]!.details.test_pass ? 1 : 0), 0)
    const passRate = keys.length > 0 ? passCount / keys.length : 0
    process.stdout.write(`Overall Score: ${this.overallScore.toFixed(2)}    Pass Rate: ${passRate}\n`)

    const rows = keys.map((key) => {
      const item = this.items[key]!
      const symbol = item.expanded ? '▼' : '▶'
      const row: Record<string, unknown> = { index: `${symbol} ${key}` }
      const details = item.details
      for (const header of Object.keys(details)) {
        if (header === 'test_pass') {
          row[header] = details[header] ? '✅' : '❌'
        } else if (item.expanded) {
          row[header] = details[header] ?? ''
        } else if (header === 'name' || header === 'evaluator' || header === 'score') {
          row[header] = details[header] ?? ''
        } else {
          row[header] = '...'
        }
      }
      return row
    })
    console.table(rows)

    for (const key of keys) {
      const item = this.items[key]!
      if (item.expanded && item.detailedResults) {
        const detailedResults = item.detailedResults
        if (detailedResults.length > 1) {
          process.stdout.write(`Detailed Metrics for Case ${key}\n`)
          detailedResults.forEach((result, i) => {
            const status = result.testPass ? '✅' : '❌'
            process.stdout.write(`  Metric ${i + 1}: Score=${result.score.toFixed(2)} ${status}\n`)
            if (result.reason) {
              process.stdout.write(`    ${result.reason}\n`)
            }
          })
        }
      }
    }
  }

  /**
   * Run the display loop. If static, the terminal will only display the report.
   *
   * @param staticMode Whether to display only (true) or allow interaction (false).
   */
  run(staticMode = false): void {
    // Node has no equivalent of Python's interactive Rich prompt loop; a single render is emitted
    // in both modes. The `staticMode` flag is preserved for API parity with the Python display.
    this.displayItems()
    if (staticMode) {
      return
    }
  }
}
