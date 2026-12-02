/**
 * Graph 2 input schema v2: the exact wire shape the app sends (adjudicationPayload.ts).
 * docs/graph2-input-schema.v2.json is a copy for pasting into the SERV console; a test keeps them equal.
 */
export const GRAPH2_INPUT_SCHEMA_V2 = {
  "$comment": "Graph 2 input schema v2 (graph2-input-v2). This is the exact wire shape the app sends and the live graph accepts (see docs/proof/graph2-schema-probe.md). Paste it into the SERV console Graph 2 input schema to replace the inferred v1 schema (docs/graph2-input-schema.json) so the console validates the extra fields instead of tolerating them.",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "packet": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "network": {
          "type": "string",
          "enum": [
            "chipnet",
            "mainnet"
          ]
        },
        "people": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "alias": {
                "type": "string"
              },
              "balanceCents": {
                "type": "integer"
              },
              "payoutAddress": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "savedAddress": {
                "type": [
                  "string",
                  "null"
                ]
              }
            },
            "required": [
              "alias",
              "balanceCents",
              "payoutAddress",
              "savedAddress"
            ]
          }
        },
        "expenses": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "id": {
                "type": "string"
              },
              "memo": {
                "type": "string"
              },
              "payer": {
                "type": "string"
              },
              "usdCents": {
                "type": "integer"
              },
              "currency": {
                "type": "string"
              },
              "splitMode": {
                "type": "string"
              },
              "shares": {
                "type": "array",
                "items": {
                  "type": "object",
                  "additionalProperties": false,
                  "properties": {
                    "person": {
                      "type": "string"
                    },
                    "amountCents": {
                      "type": "integer"
                    }
                  },
                  "required": [
                    "person",
                    "amountCents"
                  ]
                }
              }
            },
            "required": [
              "id",
              "memo",
              "payer",
              "usdCents",
              "currency",
              "splitMode",
              "shares"
            ]
          }
        },
        "transfers": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "from": {
                "type": "string"
              },
              "to": {
                "type": "string"
              },
              "amountCents": {
                "type": "integer"
              }
            },
            "required": [
              "from",
              "to",
              "amountCents"
            ]
          }
        },
        "localFindings": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "id": {
                "type": "string"
              },
              "hard": {
                "type": "boolean"
              },
              "severity": {
                "type": "string",
                "enum": [
                  "pass",
                  "info",
                  "warn",
                  "fail"
                ]
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "id",
              "hard",
              "severity",
              "message"
            ]
          }
        },
        "notes": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "network",
        "people",
        "expenses",
        "transfers",
        "localFindings",
        "notes"
      ]
    },
    "triage": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "packetValid": {
          "type": "boolean"
        },
        "validationErrors": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "hardFailureIds": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "warningIds": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "fairnessCandidates": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "person": {
                "type": "string"
              },
              "amountCents": {
                "type": "integer"
              },
              "reason": {
                "type": "string"
              },
              "expenseId": {
                "type": "string",
                "description": "exp-N, or \"unassociated\" when no single expense fits (see candidateExpenseIds)"
              },
              "candidateExpenseIds": {
                "type": "array",
                "items": {
                  "type": "string"
                }
              }
            },
            "required": [
              "person",
              "amountCents",
              "reason",
              "expenseId",
              "candidateExpenseIds"
            ]
          }
        },
        "riskTier": {
          "type": "string",
          "enum": [
            "HARD_FAIL",
            "NEEDS_CONFIRMATION",
            "CLEAN"
          ]
        },
        "disputeSignals": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "quote": {
                "type": "string"
              },
              "person": {
                "type": "string"
              },
              "kind": {
                "type": "string",
                "enum": [
                  "denial",
                  "amount",
                  "pay_later"
                ]
              },
              "unresolved": {
                "type": "boolean"
              },
              "expenseId": {
                "type": "string",
                "description": "exp-N, or \"unassociated\" when no single expense fits (see candidateExpenseIds)"
              },
              "candidateExpenseIds": {
                "type": "array",
                "items": {
                  "type": "string"
                }
              }
            },
            "required": [
              "quote",
              "person",
              "kind",
              "unresolved",
              "expenseId",
              "candidateExpenseIds"
            ]
          }
        },
        "route": {
          "type": "string",
          "enum": [
            "REJECT_PATH",
            "REVIEW_PATH",
            "FAST_PATH"
          ]
        }
      },
      "required": [
        "packetValid",
        "validationErrors",
        "hardFailureIds",
        "warningIds",
        "fairnessCandidates",
        "riskTier",
        "disputeSignals",
        "route"
      ]
    }
  },
  "required": [
    "packet",
    "triage"
  ]
} as const;
