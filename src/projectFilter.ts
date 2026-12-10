import { KeeraProject } from './types';

export function isProjectHidden(project: KeeraProject): boolean {
  return Boolean(project.hidden);
}

export function normalizeProjectSearchQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function mergeProjectVisibility(
  visibleProjects: readonly KeeraProject[],
  allProjects: readonly KeeraProject[],
): KeeraProject[] {
  const visibleIds = new Set(visibleProjects.map((project) => project.id));
  const merged: KeeraProject[] = [];
  const seenIds = new Set<number>();

  for (const project of allProjects) {
    if (seenIds.has(project.id)) {
      continue;
    }
    seenIds.add(project.id);
    merged.push({
      ...project,
      hidden: typeof project.hidden === 'boolean' ? project.hidden : !visibleIds.has(project.id),
    });
  }

  for (const project of visibleProjects) {
    if (seenIds.has(project.id)) {
      continue;
    }
    seenIds.add(project.id);
    merged.push({
      ...project,
      hidden: typeof project.hidden === 'boolean' ? project.hidden : false,
    });
  }

  return merged;
}

export function filterSidebarProjects(
  projects: readonly KeeraProject[],
  searchQuery: string,
): KeeraProject[] {
  const normalized = normalizeProjectSearchQuery(searchQuery);
  if (!normalized) {
    return projects.filter((project) => !isProjectHidden(project));
  }

  return projects.filter((project) => {
    const haystack = [project.name, project.slug, project.path]
      .filter((part): part is string => Boolean(part))
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalized);
  });
}
