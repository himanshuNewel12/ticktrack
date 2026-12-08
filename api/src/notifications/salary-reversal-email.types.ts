export interface SalaryReversalRAEmployee {
  employeeName: string;
  employeeEmail: string;
  employeeCode?: string | null;
  departmentName?: string | null;
  deductionPeriod: string;
  deductedDates: string[];
}

export interface SalaryReversalReviewEmail {
  period: string;
  periodLabel: string;
  confirmationDeadline: string;
  reviewUrl: string;
  employees: SalaryReversalRAEmployee[];
}

export interface SalaryReversalHRRow {
  employeeName: string;
  employeeEmail: string;
  employeeCode: string | null;
  departmentName: string | null;
  reportingAuthorityName: string | null;
  originalPeriod: string;
  confirmedDates: string[];
  reversedDates: string[];
  reversedDays: number;
  reason: string | null;
  decisionByName: string | null;
  decisionAt: string | null;
}

export interface SalaryReversalHREmail {
  period: string;
  periodLabel: string;
  reportUrl: string;
  totalEmployees: number;
  totalReversedDays: number;
  rows: SalaryReversalHRRow[];
}

