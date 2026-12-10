import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { StatusBadge } from '../components/ui/StatusBadge';

export interface ModulePlaceholderPageProps {
  readonly title: string;
  readonly description: string;
  readonly plannedStep: string;
}

export function ModulePlaceholderPage({
  title,
  description,
  plannedStep,
}: ModulePlaceholderPageProps) {
  return (
    <AppShell>
      <div className="mx-auto max-w-2xl py-6">
        <Card
          title={title}
          subtitle="Step 1 Design System Shell"
          highlight="cyan"
          headerAction={<StatusBadge label={plannedStep} tone="amber" />}
        >
          <p className="text-sm leading-relaxed text-slate-300">{description}</p>
          <div className="mt-6">
            <Link to="/">
              <Button variant="secondary" leftIcon={<ArrowLeft className="h-4 w-4" />}>
                Back to Overview
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    </AppShell>
  );
}
